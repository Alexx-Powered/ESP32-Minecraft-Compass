#pragma once

#include <stdbool.h>
#include <stdint.h>

typedef struct {
    float cosine;
    float sine;
    int64_t last_sample_us;
    bool initialized;
} heading_filter_t;

typedef enum {
    MAG_CONVERSION_PENDING,
    MAG_CONVERSION_READY,
    MAG_CONVERSION_STALLED,
} mag_conversion_state_t;

bool magnetometer_sample_is_recent(int64_t now_us, int64_t last_sample_us);
mag_conversion_state_t magnetometer_conversion_state(bool ready, int64_t now_us,
                                                     int64_t last_conversion_us);
float heading_filter_update(heading_filter_t *filter, float heading_degrees,
                            int64_t sample_us);
double target_bearing_degrees(double latitude_1, double longitude_1,
                              double latitude_2, double longitude_2);
