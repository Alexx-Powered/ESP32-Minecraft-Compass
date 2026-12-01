/* Exercise the production manager with a virtual clock and an in-memory NVS
 * slot; failed commits leave the previous durable bytes untouched. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#include "app_config.h"
#include "calibration.h"
#include "esp_timer.h"
#include "nvs.h"

static unsigned checks;
#define CHECK(expr) do { ++checks; if (!(expr)) { \
    fprintf(stderr, "FAIL line %d: %s\n", __LINE__, #expr); exit(1); \
} } while (0)

/* Fixed v1 bytes from the original little-endian 52-byte format; sequence 7,
 * (11,-7) mG hard-iron offset, identity matrix and original FNV-1a checksum. */
static const uint8_t v1[] = {
    0x43, 0x41, 0x4c, 0x32, 0x01, 0x00, 0x34, 0x00, 0x07, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x30, 0x41, 0x00, 0x00, 0xe0, 0xc0, 0x00, 0x00, 0x80, 0x3f,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x80, 0x3f,
    0x33, 0x33, 0x73, 0x3f, 0x00, 0x00, 0x80, 0x3f, 0x0a, 0xd7, 0x23, 0x3d,
    0xa0, 0x56, 0x78, 0x0f
};
static uint8_t saved[sizeof(v1)], staged[sizeof(v1)];
static bool has_saved, staged_write, fail_commit;
static int64_t now_us;
static unsigned attempts, commits;

int64_t esp_timer_get_time(void) { return now_us; }
int xQueueReceive(QueueHandle_t queue, void *item, unsigned ticks)
{
    (void)queue; (void)item; (void)ticks;
    abort(); /* Tests drive the same ingest/tick functions as the RTOS task. */
}
void vTaskDelete(void *task) { (void)task; abort(); }

esp_err_t nvs_open(const char *name, int mode, nvs_handle_t *handle)
{
    CHECK(strcmp(name, "mc_compass") == 0);
    if (mode == NVS_READONLY && !has_saved) return ESP_ERR_NVS_NOT_FOUND;
    *handle = 1;
    return ESP_OK;
}
esp_err_t nvs_get_blob(nvs_handle_t h, const char *key, void *dst, size_t *len)
{
    CHECK(h == 1 && strcmp(key, "cal2d") == 0);
    if (!has_saved) return ESP_ERR_NVS_NOT_FOUND;
    if (dst && *len < sizeof(saved)) return ESP_ERR_INVALID_SIZE;
    if (dst) memcpy(dst, saved, sizeof(saved));
    *len = sizeof(saved);
    return ESP_OK;
}
esp_err_t nvs_set_blob(nvs_handle_t h, const char *key, const void *src, size_t len)
{
    CHECK(h == 1 && strcmp(key, "cal2d") == 0 && len == sizeof(staged));
    memcpy(staged, src, len);
    staged_write = true;
    return ESP_OK;
}
esp_err_t nvs_commit(nvs_handle_t h)
{
    CHECK(h == 1 && staged_write);
    ++attempts;
    if (fail_commit) return ESP_FAIL;
    memcpy(saved, staged, sizeof(saved));
    has_saved = true;
    ++commits;
    return ESP_OK;
}
void nvs_close(nvs_handle_t h) { CHECK(h == 1); staged_write = false; }

static void turn(calibration_manager_t *manager, double offset_x, double pitch_deg)
{
    /* Rotate about world vertical with a fixed board pitch. The vertical
     * field projects into X when the hand tilts, while hard iron stays fixed. */
    const double pitch = pitch_deg * 0.01745329251994329577;
    for (unsigned i = 0; i < 2000; ++i) {
        double angle = i * 6.283185307179586 / 400.0;
        double horizontal_x = 240.0 * cos(angle);
        now_us += 20000;
        mag_sample_t sample = {
            .x_mg = (float)(offset_x + horizontal_x * cos(pitch) - 480.0 * sin(pitch)),
            .y_mg = (float)(-60.0 + 240.0 * sin(angle)),
            .z_mg = (float)(480.0 * cos(pitch) + horizontal_x * sin(pitch)),
            .timestamp_us = now_us,
        };
        calibration_manager_ingest(manager, &sample, now_us);
    }
}

int main(void)
{
    calibration_manager_t manager;
    calibration_snapshot_t snapshot;
    memcpy(saved, v1, sizeof(v1));
    has_saved = true;
    now_us = 1000000;
    CHECK(calibration_manager_init(&manager, true) == ESP_OK);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.valid && !snapshot.verified_this_boot &&
          snapshot.data.sequence == 7 && attempts == 0);
    float x, y;
    calibration_apply(&snapshot, 31, 23, &x, &y);
    CHECK(x == 20.0f && y == 30.0f);

    turn(&manager, 90.0, 0.0);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.valid && snapshot.verified_this_boot && snapshot.data.sequence > 7);
    CHECK(fabs(snapshot.data.offset_x - 90.0) < 5.0 && commits == 0);
    CHECK(memcmp(v1, saved, sizeof(saved)) == 0);
    now_us += APP_CALIBRATION_MIN_SAVE_INTERVAL_US;
    fail_commit = true;
    calibration_manager_tick(&manager, now_us);
    CHECK(attempts == 1 && commits == 0 && memcmp(v1, saved, sizeof(saved)) == 0);
    fail_commit = false;
    calibration_manager_tick(&manager, now_us + 1000);
    CHECK(attempts == 1);
    now_us += 60000000;
    calibration_manager_tick(&manager, now_us);
    CHECK(commits == 1 && attempts == 2);

    CHECK(calibration_manager_init(&manager, true) == ESP_OK);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.valid && !snapshot.verified_this_boot && fabs(snapshot.data.offset_x - 90.0) < 5.0);
    unsigned sequence = snapshot.data.sequence;
    turn(&manager, 90.0, 5.0);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.valid && !snapshot.verified_this_boot && snapshot.data.sequence == sequence);
    CHECK(fabs(snapshot.data.offset_x - 90.0) < 5.0 && commits == 1);
    turn(&manager, 90.0, 0.0);
    now_us += APP_CALIBRATION_MIN_SAVE_INTERVAL_US;
    calibration_manager_tick(&manager, now_us);
    calibration_manager_get(&manager, &snapshot);
    CHECK(commits == 1 && snapshot.data.sequence == sequence && snapshot.verified_this_boot);
    turn(&manager, 90.0, 5.0);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.verified_this_boot && snapshot.data.sequence == sequence && commits == 1);
    turn(&manager, 135.0, 0.0);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.data.sequence > sequence && fabs(snapshot.data.offset_x - 135.0) < 5.0);
    CHECK(commits == 2);

    saved[20] ^= 1; /* A bad checksum cannot become an active correction. */
    CHECK(calibration_manager_init(&manager, true) == ESP_OK);
    calibration_manager_get(&manager, &snapshot);
    CHECK(!snapshot.valid);
    CHECK(calibration_manager_init(&manager, false) == ESP_OK);
    turn(&manager, 90.0, 0.0);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.valid && fabs(snapshot.data.offset_x - 90.0) < 5.0 && commits == 2);
    puts("PASS: v1 restore, RAM update, flash cooldown, failed write and retry, "
         "reboot, tilt, genuine offset change, invalid checksum and RAM-only boot.");
    return 0;
}
