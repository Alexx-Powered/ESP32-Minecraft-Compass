#pragma once

#include "app_types.h"

/* One state per producer; zero-initialize before the first sample. No heap or
 * ESP-IDF dependencies. Inputs and lengths are in milligauss, time in us. */
#define CALIBRATION_FIT_CAPACITY 256U

typedef struct {
    float offset_x, offset_y;
    float m00, m01, m10, m11;
    float radius_mg, axis_ratio, radial_cv, confidence;
} calibration_fit_model_t;

typedef struct {
    float x, y, z;
} calibration_fit_point_t;

typedef struct {
    float previous_angle, displacement, low, high, sweep;
    uint32_t bins;
    bool started;
} calibration_fit_track_t;

typedef struct {
    calibration_fit_point_t points[CALIBRATION_FIT_CAPACITY];
    unsigned count, coverage_percent;
    unsigned new_points;
    int64_t first_us, last_us, last_fit_us, pending_us;
    float spacing_mg, pending_z, anchor_z;
    /* Approximate size of the center shift a fixed hand tilt could cause.
     * Read confirmed_projection_mg only when calibration_fit_push is true. */
    float anchor_projection_mg, confirmed_projection_mg;
    bool have_time, have_pending, have_anchor;
    calibration_fit_model_t pending, anchor;
    calibration_fit_track_t track;
} calibration_fit_state_t;

/* True only on confirmation by a second, disjoint, agreeing turn. On false,
 * model is unchanged. Progress includes both collection and confirmation. */
bool calibration_fit_push(calibration_fit_state_t *state,
                          const mag_sample_t *sample,
                          calibration_fit_model_t *model);
void calibration_fit_expire(calibration_fit_state_t *state, int64_t now_us);
