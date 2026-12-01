#include "navigation.h"

#include <math.h>

#include "app_config.h"

static const double DEGREES_TO_RADIANS = 0.01745329251994329577;

bool magnetometer_sample_is_recent(int64_t now_us, int64_t last_sample_us)
{
    return now_us >= last_sample_us &&
           now_us - last_sample_us <= APP_MAG_STALE_AFTER_US;
}

mag_conversion_state_t magnetometer_conversion_state(bool ready, int64_t now_us,
                                                     int64_t last_conversion_us)
{
    if (ready) {
        return MAG_CONVERSION_READY;
    }
    return magnetometer_sample_is_recent(now_us, last_conversion_us)
               ? MAG_CONVERSION_PENDING
               : MAG_CONVERSION_STALLED;
}

float heading_filter_update(heading_filter_t *filter, float heading_degrees,
                            int64_t sample_us)
{
    const float radians = heading_degrees * (float)DEGREES_TO_RADIANS;
    const float cosine = cosf(radians);
    const float sine = sinf(radians);
    if (!filter->initialized ||
        !magnetometer_sample_is_recent(sample_us, filter->last_sample_us)) {
        filter->cosine = cosine;
        filter->sine = sine;
        filter->initialized = true;
    } else {
        /* Keep the magnitude: opposite observations must cancel old evidence
         * before the average can turn to the new heading. */
        filter->cosine += APP_HEADING_FILTER_ALPHA * (cosine - filter->cosine);
        filter->sine += APP_HEADING_FILTER_ALPHA * (sine - filter->sine);
    }
    filter->last_sample_us = sample_us;

    float direction = atan2f(filter->sine, filter->cosine) /
                      (float)DEGREES_TO_RADIANS;
    if (direction < 0.0f) {
        direction += 360.0f;
    }
    return direction >= 360.0f ? 0.0f : direction;
}

double target_bearing_degrees(double latitude_1, double longitude_1,
                              double latitude_2, double longitude_2)
{
    const double origin = latitude_1 * DEGREES_TO_RADIANS;
    const double target = latitude_2 * DEGREES_TO_RADIANS;
    const double delta = (longitude_2 - longitude_1) * DEGREES_TO_RADIANS;
    const double y = sin(delta) * cos(target);
    const double x = cos(origin) * sin(target) -
                     sin(origin) * cos(target) * cos(delta);
    const double bearing = atan2(y, x) / DEGREES_TO_RADIANS;
    return bearing < 0.0 ? bearing + 360.0 : bearing;
}
