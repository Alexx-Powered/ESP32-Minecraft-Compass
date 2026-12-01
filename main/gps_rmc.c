#include "gps_rmc.h"

#include <math.h>
#include <stdlib.h>
#include <string.h>

static int hex_digit_value(char value)
{
    if (value >= '0' && value <= '9') {
        return value - '0';
    }
    if (value >= 'A' && value <= 'F') {
        return value - 'A' + 10;
    }
    if (value >= 'a' && value <= 'f') {
        return value - 'a' + 10;
    }
    return -1;
}

static bool checksum_is_valid(const char *sentence)
{
    /* NMEA uses an XOR of the payload between '$' and '*'; reject malformed
     * lines before touching the shared GPS state. */
    if (sentence == NULL || sentence[0] != '$') {
        return false;
    }

    const char *star = strchr(sentence, '*');
    if (star == NULL || star[1] == '\0' || star[2] == '\0') {
        return false;
    }
    const int high = hex_digit_value(star[1]);
    const int low = hex_digit_value(star[2]);
    if (high < 0 || low < 0) {
        return false;
    }

    uint8_t calculated = 0U;
    for (const char *cursor = sentence + 1; cursor < star; ++cursor) {
        calculated ^= (uint8_t)*cursor;
    }
    return calculated == (uint8_t)((high << 4) | low);
}

static bool parse_coordinate(const char *text, char hemisphere,
                             bool latitude, double *result)
{
    if (text == NULL || text[0] == '\0' || result == NULL) {
        return false;
    }

    char *end = NULL;
    const double raw = strtod(text, &end);
    const int maximum_degrees = latitude ? 90 : 180;
    if (end == text || *end != '\0' || !isfinite(raw) ||
        raw < 0.0 || raw > maximum_degrees * 100.0) {
        return false;
    }

    const int degrees = (int)(raw / 100.0);
    const double minutes = raw - degrees * 100.0;
    if (minutes >= 60.0) {
        return false;
    }

    const bool positive = latitude ? hemisphere == 'N' : hemisphere == 'E';
    const bool negative = latitude ? hemisphere == 'S' : hemisphere == 'W';
    if (!positive && !negative) {
        return false;
    }

    const double decimal = degrees + minutes / 60.0;
    *result = negative ? -decimal : decimal;
    return true;
}

bool gps_rmc_parse(char *sentence, int64_t now_us, gps_fix_t *state)
{
    /* RMC supplies both validity and position.  The parser accepts common
     * GPS talker IDs while preserving the last known fix on bad sentences. */
    if (sentence == NULL || state == NULL || !checksum_is_valid(sentence)) {
        return false;
    }

    char *star = strchr(sentence, '*');
    *star = '\0';

    char *fields[12] = {0};
    size_t field_count = 0U;
    char *cursor = sentence;
    while (cursor != NULL && field_count < sizeof(fields) / sizeof(fields[0])) {
        fields[field_count++] = cursor;
        char *comma = strchr(cursor, ',');
        if (comma == NULL) {
            break;
        }
        *comma = '\0';
        cursor = comma + 1;
    }

    if (field_count < 10U ||
        (strcmp(fields[0], "$GPRMC") != 0 &&
         strcmp(fields[0], "$GNRMC") != 0)) {
        return false;
    }

    const bool valid = fields[2][0] == 'A';
    double latitude = 0.0;
    double longitude = 0.0;
    if (valid) {
        if (!parse_coordinate(fields[3], fields[4][0], true, &latitude) ||
            !parse_coordinate(fields[5], fields[6][0], false, &longitude)) {
            return false;
        }
        state->latitude_deg = latitude;
        state->longitude_deg = longitude;
        state->last_fix_us = now_us;
    }
    state->rmc_seen = true;
    state->last_sentence_us = now_us;
    state->rmc_count++;
    state->valid = valid;
    return true;
}
