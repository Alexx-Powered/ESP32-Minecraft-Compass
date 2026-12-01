#include <math.h>
#include <stdio.h>
#include <stdlib.h>

#include "app_config.h"
#include "gps_rmc.h"
#include "navigation.h"

static unsigned checks;
#define CHECK(test) do { ++checks; if (!(test)) { \
    fprintf(stderr, "FAIL %s:%d: %s\n", __FILE__, __LINE__, #test); exit(1); \
} } while (0)

static void test_heading_filter(void)
{
    heading_filter_t filter = {0};
    int64_t time_us = 1000000;
    float heading = heading_filter_update(&filter, 45.0f, time_us);
    CHECK(fabsf(heading - 45.0f) < 0.001f);
    for (int i = 0; i < 8; ++i) {
        time_us += APP_MAG_SAMPLE_PERIOD_MS * 1000;
        heading = heading_filter_update(&filter, 225.0f, time_us);
    }
    CHECK(fabsf(heading - 225.0f) < 0.001f);
    CHECK(magnetometer_sample_is_recent(time_us + APP_MAG_STALE_AFTER_US, time_us));
    CHECK(!magnetometer_sample_is_recent(time_us + APP_MAG_STALE_AFTER_US + 1, time_us));
    time_us += APP_MAG_STALE_AFTER_US + 1;
    heading = heading_filter_update(&filter, 359.0f, time_us);
    CHECK(fabsf(heading - 359.0f) < 0.001f);
    heading = heading_filter_update(&filter, 1.0f, time_us + 20000);
    CHECK(heading > 359.0f && heading < 360.0f);
}

static void test_gps_precision(void)
{
    char boundary[] = "$GNRMC,120000.00,A,3958.8000,N,11620.4000,E,0.0,0.0,260826,,,A*44";
    char outside[] = "$GNRMC,120000.00,A,3958.8000,N,11620.4001,E,0.0,0.0,260826,,,A*45";
    char inside[] = "$GNRMC,120000.00,A,3958.8000,N,11620.3999,E,0.0,0.0,260826,,,A*4A";
    char malformed[] = "$GNRMC,120000.00,A,3961.1000,N,11620.4000,E,0.0,0.0,260826,,,A*47";
    char no_fix[] = "$GNRMC,120000.00,V,3958.8000,N,11620.4000,E,0.0,0.0,260826,,,A*53";
    char southwest[] = "$GPRMC,120000.00,A,3456.0000,S,05822.2000,W,0.0,0.0,260826,,,A*51";
    char beihang_vertex[] = "$GNRMC,120000.00,A,3959.07606,N,11620.08032,E,0.0,0.0,260826,,,A*47";
    gps_fix_t fix = {0};

    /* These fixes straddle the eastern edge of a fence at 116.34 degrees.
     * geo_config_evaluate_fences consumes integer microdegrees. */
    CHECK(gps_rmc_parse(boundary, 1000, &fix) && fix.valid);
    CHECK(llround(fix.longitude_deg * 1000000.0) == 116340000);
    CHECK(llround(fix.latitude_deg * 1000000.0) == 39980000);
    CHECK(fabs(target_bearing_degrees(fix.latitude_deg, fix.longitude_deg,
                                      39.98, 116.339999) - 270.0) < 0.001);
    CHECK(gps_rmc_parse(outside, 2000, &fix));
    CHECK(llround(fix.longitude_deg * 1000000.0) == 116340002);
    CHECK(gps_rmc_parse(inside, 3000, &fix));
    CHECK(llround(fix.longitude_deg * 1000000.0) == 116339998);
    CHECK(!gps_rmc_parse(malformed, 4000, &fix));
    CHECK(fix.valid && fix.last_fix_us == 3000 && fix.rmc_count == 3);
    CHECK(gps_rmc_parse(no_fix, 5000, &fix));
    CHECK(!fix.valid && fix.last_fix_us == 3000 && fix.last_sentence_us == 5000);
    CHECK(gps_rmc_parse(southwest, 6000, &fix) && fix.valid);
    CHECK(fabs(fix.latitude_deg + 34.9333333333) < 1e-9);
    CHECK(fabs(fix.longitude_deg + 58.37) < 1e-9);

    /* The first vertex in docs/examples/beihang-fence.geojson, at the
     * exact microdegree precision used by the inclusive-edge geometry test. */
    CHECK(gps_rmc_parse(beihang_vertex, 7000, &fix) && fix.valid);
    CHECK(llround(fix.longitude_deg * 1000000.0) == 116334672);
    CHECK(llround(fix.latitude_deg * 1000000.0) == 39984601);
}

static void test_magnetometer_reset(void)
{
    const int64_t last_sample = 2000000;
    const int64_t timeout = last_sample + APP_MAG_STALE_AFTER_US;
    CHECK(magnetometer_conversion_state(true, last_sample, last_sample) ==
          MAG_CONVERSION_READY);
    /* A reset leaves I2C reachable. Each DRDY-low poll must leave the last
     * conversion time alone until the task can request reconfiguration. */
    for (int64_t poll = last_sample; poll <= timeout;
         poll += APP_MAG_SAMPLE_PERIOD_MS * 1000) {
        CHECK(magnetometer_conversion_state(false, poll, last_sample) ==
              MAG_CONVERSION_PENDING);
    }
    CHECK(magnetometer_conversion_state(false, timeout + 1, last_sample) ==
          MAG_CONVERSION_STALLED);
    CHECK(magnetometer_conversion_state(true, timeout + 1, last_sample) ==
          MAG_CONVERSION_READY);
}

int main(void)
{
    test_heading_filter();
    test_gps_precision();
    test_magnetometer_reset();
    printf("Navigation: %u checks passed\n", checks);
    return 0;
}
