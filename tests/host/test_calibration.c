/* Replay deterministic magnetometer measurements through the
 * firmware's actual estimator. Angles are known only to the test harness. */
#include <math.h>
#include <inttypes.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "calibration_fit.h"

static const double pi = 3.14159265358979323846;
static const int64_t period_us = 20000;

typedef enum {
    UNIFORM, NONUNIFORM, PAUSED, STATIONARY, SHORT_ARC, LINE, SPIKES,
    Z_SPIKES, INITIAL_Z_SPIKE, ROCKING, WEAK_FIELD, TILTED_YAW, WEAK_ROCKING
} motion_t;

typedef struct {
    const char *name;
    motion_t motion;
    double seconds_per_turn;
    unsigned seconds;
    bool should_calibrate;
} replay_t;

static const replay_t cases[] = {
    {"quick full turns", UNIFORM, 3.0, 18, true},
    {"slow full turns", UNIFORM, 40.0, 180, true},
    {"uneven speed", NONUNIFORM, 10.0, 55, true},
    {"turn, pause, resume", PAUSED, 8.0, 66, true},
    {"isolated spikes", SPIKES, 8.0, 54, true},
    {"isolated Z-only spikes", Z_SPIKES, 6.0, 15, true},
    {"Z spike at power-on", INITIAL_Z_SPIKE, 6.0, 15, true},
    {"weak-field level turns", WEAK_FIELD, 6.0, 15, true},
    {"yaw turns, board pitched 5 deg", TILTED_YAW, 6.0, 15, true},
    {"rocking, fixed yaw", ROCKING, 0, 45, false},
    {"weak-field rocking, fixed yaw", WEAK_ROCKING, 0, 45, false},
    {"stationary with noise", STATIONARY, 0, 60, false},
    {"70-degree back-and-forth", SHORT_ARC, 0, 150, false},
    {"linearly varying field", LINE, 0, 90, false},
};

/* Project a fixed world field through yaw about world vertical, then pitch
 * and roll about the board axes. angle is the ideal horizontal direction
 * seen in board coordinates (opposite the board's physical yaw). */
static mag_sample_t body_field(double horizontal, double vertical, double angle,
                               double pitch, double roll, int64_t time_us)
{
    const double x = horizontal * cos(angle);
    const double y = horizontal * sin(angle);
    const double pitched_z = x * sin(pitch) + vertical * cos(pitch);
    mag_sample_t sample = {0};
    sample.x_mg = (float)(x * cos(pitch) - vertical * sin(pitch));
    sample.y_mg = (float)(y * cos(roll) + pitched_z * sin(roll));
    sample.z_mg = (float)(pitched_z * cos(roll) - y * sin(roll));
    sample.timestamp_us = time_us;
    return sample;
}

/* Generate held-out headings with the same field, sensor and mounting
 * attitude as the training motion, without its noise or transients. */
static mag_sample_t measurement(double angle, int64_t time_us, motion_t motion)
{
    if (motion == TILTED_YAW) {
        return body_field(240.0, 480.0, angle, 5.0 * pi / 180.0, 0.0, time_us);
    }
    if (motion == ROCKING || motion == WEAK_ROCKING) {
        return body_field(motion == ROCKING ? 100.0 : 50.0,
                          motion == ROCKING ? 500.0 : 520.0, angle, 0.0, 0.0, time_us);
    }
    const double horizontal = motion == WEAK_FIELD ? 100.0 : 320.0;
    const double x = horizontal * cos(angle);
    const double y = horizontal * sin(angle);
    mag_sample_t s = {0};
    s.x_mg = (float)(95.0 + 1.30 * x + 0.20 * y);
    s.y_mg = (float)(-70.0 + 0.20 * x + 0.85 * y);
    s.z_mg = motion == WEAK_FIELD ? 500.0f : 260.0f;
    s.timestamp_us = time_us;
    return s;
}

static mag_sample_t sample_at(const replay_t *run, unsigned i)
{
    const double t = i * (period_us / 1000000.0);
    double angle = 0.0;
    if (run->seconds_per_turn > 0) {
        angle = 2.0 * pi * t / run->seconds_per_turn;
    }
    if (run->motion == NONUNIFORM) {
        angle += 0.87 * sin(angle);
    } else if (run->motion == PAUSED) {
        /* Stop for six seconds at the halfway point of each turn. */
        const double cycle = run->seconds_per_turn + 6.0;
        const double phase = fmod(t, cycle);
        const double half_turn = run->seconds_per_turn / 2.0;
        const double moving_seconds = fmin(phase, half_turn) +
                                      fmax(0.0, phase - half_turn - 6.0);
        angle = 2.0 * pi * moving_seconds / run->seconds_per_turn;
    } else if (run->motion == SHORT_ARC) {
        angle = (35.0 * pi / 180.0) * sin(t);
    }
    mag_sample_t s = measurement(angle, (i + 1LL) * period_us, run->motion);
    if (run->motion == LINE) {
        s.x_mg = (float)(90.0 + 300.0 * sin(t));
        s.y_mg = 0.6f * s.x_mg + 25.0f;
    } else if (run->motion == ROCKING || run->motion == WEAK_ROCKING) {
        /* Yaw stays zero. The ellipse in XY comes only from rocking. */
        const double phase = 2.0 * pi * t / 4.0;
        const double pitch = (7.0 * pi / 180.0) * sin(phase);
        const double roll = (7.0 * pi / 180.0) * cos(phase);
        s = body_field(run->motion == ROCKING ? 100.0 : 50.0,
                       run->motion == ROCKING ? 500.0 : 520.0,
                       0.0, pitch, roll, s.timestamp_us);
    }
    s.x_mg += (float)(2.0 * sin(i * 1.31));
    s.y_mg += (float)(2.0 * cos(i * 2.13));
    s.z_mg += (float)(1.5 * sin(i * 0.71));
    if (run->motion == SPIKES && i % 97 == 43) {
        s.x_mg += 140.0f;
        s.y_mg -= 100.0f;
    } else if (run->motion == Z_SPIKES && i % 139 == 57) {
        s.z_mg += 600.0f;
    } else if (run->motion == INITIAL_Z_SPIKE && i == 0) {
        s.z_mg += 700.0f;
    }
    return s;
}

/* An independent, noise-free angle sweep checks the orientation of the
 * fitted matrix. A circle with the wrong heading would fail this check. */
static double check_sweep(const calibration_fit_model_t *m, motion_t motion, FILE *csv)
{
    double worst = 0.0;
    if (csv) {
        fprintf(csv, "reference_deg,raw_x_mg,raw_y_mg,corrected_x_mg,"
                     "corrected_y_mg,raw_error_deg,corrected_error_deg\n");
    }
    for (unsigned degree = 0; degree < 360; ++degree) {
        const double rad = degree * pi / 180.0;
        const mag_sample_t s = measurement(rad, 0, motion);
        const double x = s.x_mg - m->offset_x;
        const double y = s.y_mg - m->offset_y;
        const double cx = m->m00 * x + m->m01 * y;
        const double cy = m->m10 * x + m->m11 * y;
        const double raw_error = remainder(atan2(s.y_mg, s.x_mg) * 180.0 / pi - degree, 360.0);
        const double error = remainder(atan2(cy, cx) * 180.0 / pi - degree, 360.0);
        if (!isfinite(error)) {
            return HUGE_VAL;
        }
        worst = fmax(worst, fabs(error));
        if (csv) {
            fprintf(csv, "%u,%.5f,%.5f,%.5f,%.5f,%.5f,%.5f\n", degree,
                    s.x_mg, s.y_mg, cx, cy, raw_error, error);
        }
    }
    return worst;
}

/* Accept a complete idf.py monitor log. Only the tagged lines participate in
 * the replay. A new boot starts a new estimator, just as it does on-device. */
static int replay_log(const char *path)
{
    FILE *log = fopen(path, "r");
    if (log == NULL) {
        perror(path);
        return 2;
    }
    calibration_fit_state_t state = {0};
    calibration_fit_model_t model = {0};
    char line[512];
    unsigned line_no = 0, samples = 0, confirmations = 0;
    int64_t last_time = -1;
    while (fgets(line, sizeof(line), log)) {
        ++line_no;
        const char *tag = strstr(line, "CALCSV,");
        if (tag == NULL) {
            continue;
        }
        mag_sample_t s = {0};
        if (sscanf(tag, "CALCSV,%" SCNd64 ",%f,%f,%f", &s.timestamp_us,
                   &s.x_mg, &s.y_mg, &s.z_mg) != 4 || s.timestamp_us < 0 ||
            !isfinite(s.x_mg) || !isfinite(s.y_mg) || !isfinite(s.z_mg)) {
            fprintf(stderr, "%s:%u: invalid CALCSV record\n", path, line_no);
            fclose(log);
            return 2;
        }
        if (s.timestamp_us < last_time) {
            memset(&state, 0, sizeof(state));
        }
        last_time = s.timestamp_us;
        ++samples;
        if (calibration_fit_push(&state, &s, &model)) {
            ++confirmations;
            printf("Confirmed at %.3f s: offset (%.1f, %.1f) mG, axis ratio %.2f\n",
                   s.timestamp_us / 1e6, model.offset_x, model.offset_y, model.axis_ratio);
        }
    }
    const bool read_failed = ferror(log) != 0;
    fclose(log);
    if (read_failed || samples == 0) {
        fprintf(stderr, "%s: no complete recording could be read\n", path);
        return 2;
    }
    printf("%u field samples, %u confirmed turn pairs\n", samples, confirmations);
    return 0;
}

int main(int argc, char **argv)
{
    if (argc == 3 && strcmp(argv[1], "--replay") == 0) {
        return replay_log(argv[2]);
    }
    bool export_csv = argc == 3 && strcmp(argv[1], "--csv") == 0;
    if (argc != 1 && !export_csv) {
        fprintf(stderr, "Usage: %s [--csv sweep.csv | --replay monitor.log]\n", argv[0]);
        return 2;
    }
    puts("50 Hz synthetic replay | time of first accepted calibration | "
         "max error on independent 360-heading sweep");
    bool pass = true;
    for (size_t k = 0; k < sizeof(cases) / sizeof(cases[0]); ++k) {
        const replay_t *run = &cases[k];
        calibration_fit_state_t state = {0};
        calibration_fit_model_t m = {0};
        const unsigned samples = run->seconds * 50U;
        unsigned accepted = 0;
        double first_seconds = 0.0, worst_error = 0.0;
        for (unsigned i = 0; i < samples; ++i) {
            const mag_sample_t s = sample_at(run, i);
            if (!calibration_fit_push(&state, &s, &m)) {
                continue;
            }
            FILE *csv = NULL;
            if (accepted++ == 0) {
                first_seconds = (double)s.timestamp_us / 1000000.0;
                if (export_csv && run->motion == NONUNIFORM) {
                    csv = fopen(argv[2], "w");
                    if (!csv) {
                        perror(argv[2]);
                        return 2;
                    }
                }
            }
            worst_error = fmax(worst_error, check_sweep(&m, run->motion, csv));
            if (csv && fclose(csv) != 0) {
                perror(argv[2]);
                return 2;
            }
        }
        bool ok = (accepted > 0) == run->should_calibrate && worst_error < 4.0;
        if (accepted) {
            printf("%-26s %5u samples  accepted at %6.2f s   max %5.2f deg  %s\n",
                   run->name, samples, first_seconds, worst_error, ok ? "PASS" : "FAIL");
        } else {
            printf("%-26s %5u samples  waiting                         %s\n",
                   run->name, samples, ok ? "PASS" : "FAIL");
        }
        pass = pass && ok;
    }
    return pass ? 0 : 1;
}
