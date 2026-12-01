#include "calibration_fit.h"

#include <float.h>
#include <math.h>
#include <string.h>

#define PI_F 3.14159265358979323846f
#define BIN_COUNT 24U
#define MIN_POINTS 24U
#define FIT_BATCH 8U
#define SEED_TRIALS 24U
#define MIN_FIT_INTERVAL_US 200000LL
#define WINDOW_US 120000000LL
#define MAX_GAP_US 2000000LL
#define CONFIRM_US (2LL * WINDOW_US)
#define MIN_SPACING_MG 5.0f
/* Coverage is measured in corrected coordinates. Allow the first and last
 * samples to miss the exact crossing by less than one 15-degree sector. */
#define TURN_RAD (350.0f * PI_F / 180.0f)
#define MAX_STEP_RAD (55.0f * PI_F / 180.0f)
#define MIN_RADIUS_MG 40.0f
#define MAX_RADIUS_MG 750.0f
#define MAX_AXIS_RATIO 4.0f
#define MIN_INLIER_FRACTION 0.84f
#define MAX_RADIAL_RMS 0.055f

typedef struct {
    double x, y, scale;
} normalization_t;

static float corrected(const calibration_fit_model_t *model,
                       const calibration_fit_point_t *point, float *x, float *y)
{
    float dx = point->x - model->offset_x;
    float dy = point->y - model->offset_y;
    *x = model->m00 * dx + model->m01 * dy;
    *y = model->m10 * dx + model->m11 * dy;
    return sqrtf(*x * *x + *y * *y);
}

static unsigned angle_bin(float angle)
{
    int bin = (int)((angle + PI_F) * (BIN_COUNT / (2.0f * PI_F)));
    return (unsigned)bin % BIN_COUNT;
}

static unsigned occupied(uint32_t mask)
{
    unsigned count = 0;
    while (mask) {
        mask &= mask - 1U;
        ++count;
    }
    return count;
}

static void track_angle(calibration_fit_track_t *track, float angle)
{
    track->bins |= 1UL << angle_bin(angle);
    if (track->started) {
        float delta = angle - track->previous_angle;
        if (delta > PI_F) {
            delta -= 2.0f * PI_F;
        }
        if (delta < -PI_F) {
            delta += 2.0f * PI_F;
        }
        if (fabsf(delta) <= MAX_STEP_RAD) {
            track->displacement += delta;
            track->low = fminf(track->low, track->displacement);
            track->high = fmaxf(track->high, track->displacement);
            track->sweep = fmaxf(track->sweep, track->high - track->low);
        } else {
            /* Missing a large part of the trajectory is not proof it was
             * traversed. Begin a new continuous segment. */
            track->low = track->high = track->displacement = 0.0f;
        }
    }
    track->started = true;
    track->previous_angle = angle;
}

static unsigned turn_progress(const calibration_fit_track_t *track)
{
    float fraction = fminf(track->sweep / TURN_RAD, (float)occupied(track->bins) / BIN_COUNT);
    return (unsigned)(100.0f * fminf(fraction, 1.0f));
}

static bool complete(const calibration_fit_track_t *track)
{
    if (track->sweep < TURN_RAD || occupied(track->bins) < BIN_COUNT - 2U) {
        return false;
    }
    for (unsigned i = 0; i < BIN_COUNT; ++i) {
        uint32_t pair = (1UL << i) | (1UL << ((i + 1U) % BIN_COUNT));
        if (!(track->bins & pair)) {
            return false;
        }
    }
    return true;
}

/* Fix trace(Q)=2 in (u^T Q u + linear.u + c)=0. This removes the arbitrary
 * conic scale without constraining the ellipse center or orientation. */
static void add_equation(double system[5][6], const normalization_t *norm,
                         const calibration_fit_point_t *point, double weight)
{
    double x = (point->x - norm->x) / norm->scale;
    double y = (point->y - norm->y) / norm->scale;
    double row[6] = {x * x - y * y, 2.0 * x * y, x, y, 1.0, -(x * x + y * y)};
    for (unsigned i = 0; i < 5; ++i) {
        for (unsigned j = i; j < 6; ++j) {
            system[i][j] += weight * row[i] * row[j];
        }
    }
}

static bool solve_model(double a[5][6], const normalization_t *norm,
                        calibration_fit_model_t *model)
{
    double largest = 0;
    for (unsigned i = 0; i < 5; ++i) {
        largest = fmax(largest, a[i][i]);
        for (unsigned j = 0; j < i; ++j) {
            a[i][j] = a[j][i];
        }
    }
    for (unsigned i = 0; i < 5; ++i) {
        unsigned pivot = i;
        for (unsigned r = i + 1; r < 5; ++r) {
            if (fabs(a[r][i]) > fabs(a[pivot][i])) {
                pivot = r;
            }
        }
        if (fabs(a[pivot][i]) <= 1e-10 * largest) {
            return false;
        }
        for (unsigned c = i; c < 6; ++c) {
            double tmp = a[i][c];
            a[i][c] = a[pivot][c];
            a[pivot][c] = tmp;
        }
        double diagonal = a[i][i];
        for (unsigned c = i; c < 6; ++c) {
            a[i][c] /= diagonal;
        }
        for (unsigned r = 0; r < 5; ++r) {
            if (r == i) {
                continue;
            }
            double factor = a[r][i];
            for (unsigned c = i; c < 6; ++c) {
                a[r][c] -= factor * a[i][c];
            }
        }
    }
    double xx = 1.0 + a[0][5], yy = 1.0 - a[0][5], xy = a[1][5];
    double det = xx * yy - xy * xy;
    if (det <= 0.0) {
        return false;
    }
    double cx = (xy * a[3][5] - yy * a[2][5]) / (2.0 * det);
    double cy = (xy * a[2][5] - xx * a[3][5]) / (2.0 * det);
    double k = -0.5 * (cx * a[2][5] + cy * a[3][5]) - a[4][5];
    if (k <= 0.0) {
        return false;
    }
    /* sqrt(Q) = (Q + sqrt(det(Q)) I) / sqrt(trace(Q)+2sqrt(det(Q))).
     * Normalize its determinant to one, preserving the geometric mean
     * radius and introducing no arbitrary yaw rotation. */
    double root = sqrt(det);
    double divisor = sqrt((2.0 + 2.0 * root) * root);
    double radius = norm->scale * sqrt(k / root);
    double ratio = (1.0 + sqrt(fmax(0.0, 1.0 - det))) / root;
    if (!(radius >= MIN_RADIUS_MG && radius <= MAX_RADIUS_MG && ratio <= MAX_AXIS_RATIO)) {
        return false;
    }
    model->offset_x = (float)(norm->x + cx * norm->scale);
    model->offset_y = (float)(norm->y + cy * norm->scale);
    model->m00 = (float)((xx + root) / divisor);
    model->m01 = model->m10 = (float)(xy / divisor);
    model->m11 = (float)((yy + root) / divisor);
    model->radius_mg = (float)radius;
    model->axis_ratio = (float)ratio;
    return true;
}

/* Noise floor in mG plus fractional radial tolerance; a tight floor alone
 * would penalize strong fields, a fractional threshold alone weak ones. */
static float tolerance(const calibration_fit_model_t *model)
{
    return 3.0f + 0.085f * model->radius_mg;
}

static float consensus(const calibration_fit_state_t *s, const calibration_fit_model_t *model)
{
    float score = 0.0f, limit = tolerance(model);
    for (unsigned i = 0; i < s->count; ++i) {
        float x, y;
        float error = fabsf(corrected(model, &s->points[i], &x, &y) - model->radius_mg) / limit;
        score += fmaxf(0.0f, 1.0f - error * error);
    }
    return score;
}

static bool seed(const calibration_fit_state_t *s, const normalization_t *norm,
                 calibration_fit_model_t *best)
{
    uint32_t rng = 0x9e3779b9U + s->count;
    float best_score = 0.0f;
    for (unsigned trial = 0; trial <= SEED_TRIALS; ++trial) {
        double eq[5][6] = {{0}};
        if (trial == 0) {
            for (unsigned i = 0; i < s->count; ++i) {
                add_equation(eq, norm, &s->points[i], 1.0);
            }
        } else {
            /* One observation from each chronological fifth. On a genuine
             * turn this gives separated points even with a dense slow arc. */
            for (unsigned i = 0; i < 5; ++i) {
                unsigned lo = i * s->count / 5U;
                unsigned hi = (i + 1U) * s->count / 5U;
                rng = 1664525U * rng + 1013904223U;
                unsigned index = lo + ((rng >> 8) % (hi - lo));
                add_equation(eq, norm, &s->points[index], 1.0);
            }
        }
        calibration_fit_model_t candidate = {0};
        if (!solve_model(eq, norm, &candidate)) {
            continue;
        }
        float score = consensus(s, &candidate);
        if (score > best_score) {
            best_score = score;
            *best = candidate;
            if (score > 0.98f * s->count) {
                break;
            }
        }
    }
    return best_score > 0.55f * s->count;
}

/* Mark radial inliers and give each occupied sector the same total influence. */
static unsigned classify(const calibration_fit_state_t *state,
                         const calibration_fit_model_t *model,
                         uint8_t bins[CALIBRATION_FIT_CAPACITY], unsigned histogram[BIN_COUNT])
{
    memset(histogram, 0, BIN_COUNT * sizeof(histogram[0]));
    unsigned count = 0;
    for (unsigned i = 0; i < state->count; ++i) {
        float x, y;
        float radius = corrected(model, &state->points[i], &x, &y);
        if (fabsf(radius - model->radius_mg) > tolerance(model)) {
            bins[i] = UINT8_MAX;
            continue;
        }
        bins[i] = (uint8_t)angle_bin(atan2f(y, x));
        ++histogram[bins[i]];
        ++count;
    }
    return count;
}

static bool sufficient(unsigned inliers, unsigned samples)
{
    return inliers >= MIN_POINTS && inliers >= MIN_INLIER_FRACTION * samples;
}

static float median_z(const calibration_fit_state_t *s, const uint8_t *bins)
{
    /* Bounded Shell sort on at most 256 scalar values. A few independent Z
     * transients should not hide a planar rotation or set its noise floor. */
    float values[CALIBRATION_FIT_CAPACITY];
    unsigned n = 0;
    for (unsigned i = 0; i < s->count; ++i) {
        if (bins[i] != UINT8_MAX) {
            values[n++] = s->points[i].z;
        }
    }
    for (unsigned gap = n / 2U; gap; gap /= 2U) {
        for (unsigned i = gap; i < n; ++i) {
            float value = values[i];
            unsigned j = i;
            while (j >= gap && values[j - gap] > value) {
                values[j] = values[j - gap];
                j -= gap;
            }
            values[j] = value;
        }
    }
    return values[n / 2U];
}

typedef struct {
    double weight, x, y, z, xx, xy, yy, xz, yz, zz;
} field_moments_t;

static bool level_field(const field_moments_t *m, float radius, float mean_z,
                        bool broad_arc, float *projection_mg)
{
    *projection_mg = 0.0f;
    /* Rocking by A degrees without yaw produces a horizontal radius of about
     * |vertical field| sin(A). A small ring in a strong axial field therefore
     * needs stricter tilt evidence. When the ring is larger, allow an ordinary
     * stable hand tilt. The ratio uses measured Z, including any axial bias. */
    float ring_to_axial = radius / fmaxf(fabsf(mean_z), 1.0f);
    float blend = fminf(1.0f, fmaxf(0.0f, (ring_to_axial - 0.30f) / 0.18f));
    float slope_limit = 0.055f + blend * 0.085f; /* tan(3.1°) to tan(8.0°) */
    double z_variance = (m->zz - m->z * m->z / m->weight) / m->weight;
    float rms_limit = 5.0f + fmaxf(0.08f, 0.8f * slope_limit) * radius;
    if (z_variance > rms_limit * rms_limit) {
        return false;
    }
    if (!broad_arc) {
        return true;
    }
    /* During level yaw Z is constant. Pitch/roll rocking can trace a near
     * perfect XY ellipse at fixed heading, but usually adds a coherent first
     * harmonic to Z. Regress Z on corrected cos(yaw), sin(yaw) with an
     * intercept; constant Z bias therefore does not count as tilt. */
    double xx = m->xx - m->x * m->x / m->weight;
    double yy = m->yy - m->y * m->y / m->weight;
    double xy = m->xy - m->x * m->y / m->weight;
    double xz = m->xz - m->x * m->z / m->weight;
    double yz = m->yz - m->y * m->z / m->weight;
    double det = xx * yy - xy * xy;
    if (det <= 0.001 * m->weight * m->weight) {
        return false;
    }
    double cosine = (yy * xz - xy * yz) / det;
    double sine = (xx * yz - xy * xz) / det;
    double amplitude = sqrt(cosine * cosine + sine * sine);
    double harmonic_limit = 1.0 + blend + slope_limit * radius;
    if (amplitude > harmonic_limit) {
        return false;
    }
    double slope = amplitude / radius;
    if (slope > 0.035) { /* about 2 degrees; smaller slopes approach the noise floor */
        *projection_mg = (float)(fabs(mean_z) * slope);
    }
    return true;
}

static bool validate_turn(calibration_fit_state_t *s, calibration_fit_model_t *model,
                          uint8_t *bins, unsigned *histogram)
{
    unsigned inliers = classify(s, model, bins, histogram);
    if (!sufficient(inliers, s->count)) {
        return false;
    }
    float baseline_z = median_z(s, bins);
    float spike_limit = 11.0f + 0.18f * model->radius_mg;
    for (unsigned i = 0; i < s->count; ++i) {
        if (bins[i] != UINT8_MAX && fabsf(s->points[i].z - baseline_z) > spike_limit) {
            --histogram[bins[i]];
            bins[i] = UINT8_MAX;
            --inliers;
        }
    }
    if (!sufficient(inliers, s->count)) {
        return false;
    }

    calibration_fit_track_t track = {0};
    field_moments_t m = {0};
    double radial_sum = 0.0;
    for (unsigned i = 0; i < s->count; ++i) {
        if (bins[i] == UINT8_MAX) {
            continue;
        }
        float x, y;
        float radius = corrected(model, &s->points[i], &x, &y);
        track_angle(&track, atan2f(y, x));
        double weight = 1.0 / histogram[bins[i]];
        double residual = radius / model->radius_mg - 1.0;
        radial_sum += weight * residual * residual;
        double cx = x / radius;
        double cy = y / radius;
        double dz = s->points[i].z - baseline_z;
        m.weight += weight;
        m.x += weight * cx;
        m.y += weight * cy;
        m.z += weight * dz;
        m.xx += weight * cx * cx;
        m.xy += weight * cx * cy;
        m.yy += weight * cy * cy;
        m.xz += weight * cx * dz;
        m.yz += weight * cy * dz;
        m.zz += weight * dz * dz;
    }
    model->radial_cv = (float)sqrt(radial_sum / m.weight);
    float mean_z = baseline_z + (float)(m.z / m.weight);
    float projection_mg;
    if (model->radial_cv > MAX_RADIAL_RMS ||
        !level_field(&m, model->radius_mg, mean_z, occupied(track.bins) >= 18U,
                     &projection_mg)) {
        return false;
    }
    model->confidence =
        fminf(1.0f, 0.5f * ((float)inliers / s->count + 1.0f - model->radial_cv));
    s->anchor = *model;
    s->anchor_z = mean_z;
    s->anchor_projection_mg = projection_mg;
    s->track = track;
    s->have_anchor = true;
    return true;
}

static bool fit_turn(calibration_fit_state_t *s)
{
    float min_x = FLT_MAX, min_y = FLT_MAX, max_x = -FLT_MAX, max_y = -FLT_MAX;
    for (unsigned i = 0; i < s->count; ++i) {
        min_x = fminf(min_x, s->points[i].x);
        max_x = fmaxf(max_x, s->points[i].x);
        min_y = fminf(min_y, s->points[i].y);
        max_y = fmaxf(max_y, s->points[i].y);
    }
    if (fminf(max_x - min_x, max_y - min_y) < MIN_RADIUS_MG) {
        return false;
    }
    normalization_t norm = {(max_x + min_x) * 0.5, (max_y + min_y) * 0.5,
                            0.5 * fmax(max_x - min_x, max_y - min_y)};
    calibration_fit_model_t model = {0};
    if (!seed(s, &norm, &model)) {
        return false;
    }

    uint8_t bins[CALIBRATION_FIT_CAPACITY];
    unsigned histogram[BIN_COUNT];
    for (unsigned pass = 0; pass < 2; ++pass) {
        if (!sufficient(classify(s, &model, bins, histogram), s->count)) {
            return false;
        }
        double equations[5][6] = {{0}};
        for (unsigned i = 0; i < s->count; ++i) {
            if (bins[i] != UINT8_MAX) {
                add_equation(equations, &norm, &s->points[i], 1.0 / histogram[bins[i]]);
            }
        }
        if (!solve_model(equations, &norm, &model)) {
            return false;
        }
    }
    return validate_turn(s, &model, bins, histogram);
}

static void clear_turn(calibration_fit_state_t *s)
{
    s->count = s->new_points = 0;
    s->have_anchor = false;
    s->first_us = s->last_fit_us = 0;
    s->spacing_mg = MIN_SPACING_MG;
    s->coverage_percent = s->have_pending ? 50 : 0;
}

void calibration_fit_expire(calibration_fit_state_t *s, int64_t now)
{
    if (!s || now < 0) {
        return;
    }
    if (s->have_time && (now < s->last_us || now - s->last_us > MAX_GAP_US)) {
        s->have_pending = s->have_time = false;
        clear_turn(s);
    }
    if (s->have_pending && now - s->pending_us > CONFIRM_US) {
        s->have_pending = false;
        clear_turn(s);
    }
    if (s->count && now - s->first_us > WINDOW_US) {
        clear_turn(s);
    }
}

static bool agree(const calibration_fit_state_t *s)
{
    const calibration_fit_model_t *a = &s->anchor, *p = &s->pending;
    float r = fminf(a->radius_mg, p->radius_mg);
    return hypotf(a->offset_x - p->offset_x, a->offset_y - p->offset_y) < 2.0f + 0.06f * r &&
           fabsf(a->radius_mg - p->radius_mg) < 2.0f + 0.08f * r &&
           fabsf(s->anchor_z - s->pending_z) < 6.0f + 0.08f * r &&
           fabsf(a->m00 - p->m00) < 0.09f && fabsf(a->m11 - p->m11) < 0.09f &&
           fabsf(a->m01 - p->m01) < 0.09f;
}

bool calibration_fit_push(calibration_fit_state_t *s, const mag_sample_t *sample,
                          calibration_fit_model_t *out)
{
    if (!s || !sample || !out || sample->timestamp_us < 0) {
        return false;
    }
    int64_t now = sample->timestamp_us;
    if (s->have_time && now <= s->last_us) {
        return false;
    }
    calibration_fit_expire(s, now);
    float x = sample->x_mg, y = sample->y_mg, z = sample->z_mg;
    float field2 = x * x + y * y + z * z;
    /* Raw field has not yet been de-biased. Allow hard iron, but never fit a
     * sensor near zero, saturation, or non-finite values. */
    if (!(field2 >= 40.0f * 40.0f && field2 <= 1800.0f * 1800.0f)) {
        return false;
    }
    s->last_us = now;
    s->have_time = true;
    if (!s->count) {
        s->spacing_mg = MIN_SPACING_MG;
        s->first_us = now;
    } else {
        calibration_fit_point_t last = s->points[s->count - 1];
        float dx = x - last.x, dy = y - last.y;
        if (dx * dx + dy * dy < s->spacing_mg * s->spacing_mg) {
            return false;
        }
    }
    if (s->count == CALIBRATION_FIT_CAPACITY) {
        /* Decimate in acquisition order, retaining the first point. Increase
         * the spatial step so a slow full turn cannot exhaust the window. */
        for (unsigned i = 0; i < s->count / 2; ++i) {
            s->points[i] = s->points[2 * i];
        }
        s->count /= 2;
        s->spacing_mg = fminf(s->spacing_mg * 1.6f, 20.0f);
        s->new_points = FIT_BATCH;
    }
    calibration_fit_point_t point = {x, y, z};
    s->points[s->count++] = point;
    ++s->new_points;
    bool crossed = false;
    if (s->have_anchor) {
        float cx, cy;
        float r = corrected(&s->anchor, &point, &cx, &cy);
        if (fabsf(r - s->anchor.radius_mg) <= tolerance(&s->anchor)) {
            track_angle(&s->track, atan2f(cy, cx));
        }
        crossed = complete(&s->track);
    }
    if (s->count >= MIN_POINTS && (crossed || (s->new_points >= FIT_BATCH &&
                                               now - s->last_fit_us >= MIN_FIT_INTERVAL_US))) {
        s->last_fit_us = now;
        s->new_points = 0;
        s->have_anchor = false;
        fit_turn(s);
    }
    unsigned progress = s->have_anchor ? turn_progress(&s->track) : 0;
    s->coverage_percent = (s->have_pending ? 50U : 0U) + progress / 2U;
    if (!s->have_anchor || !complete(&s->track)) {
        return false;
    }
    bool confirmed = s->have_pending && agree(s);
    if (confirmed) {
        *out = s->anchor;
        s->confirmed_projection_mg = s->anchor_projection_mg;
    } else {
        s->pending = s->anchor;
        s->pending_z = s->anchor_z;
        s->pending_us = now;
    }
    s->have_pending = !confirmed;
    clear_turn(s);
    return confirmed;
}
