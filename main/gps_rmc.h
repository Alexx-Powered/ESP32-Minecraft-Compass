#pragma once

#include "app_types.h"

/* Splits a writable NMEA sentence in place. True publishes a new GPS state,
 * including an explicit no-fix report. Times are monotonic microseconds. */
bool gps_rmc_parse(char *sentence, int64_t now_us, gps_fix_t *state);
