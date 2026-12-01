/* Exercise the production manager with a virtual clock and an in-memory NVS
 * slot; failed commits leave the previous durable bytes untouched. */
#include <math.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#ifdef HOST_PTHREAD_MUTEX
#include <errno.h>
#include <semaphore.h>
#include <time.h>
#endif

#include "app_config.h"
#include "calibration.h"
#include "esp_timer.h"
#include "nvs.h"

#define CHECK(expr) do { if (!(expr)) { \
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

#ifdef HOST_PTHREAD_MUTEX
static bool pause_commit;
static sem_t commit_started, resume_commit;

static void wait_for_signal(sem_t *signal)
{
    struct timespec deadline;
    CHECK(clock_gettime(CLOCK_REALTIME, &deadline) == 0);
    deadline.tv_sec += 3;
    int rc;
    do {
        rc = sem_timedwait(signal, &deadline);
    } while (rc != 0 && errno == EINTR);
    CHECK(rc == 0);
}
#endif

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
#ifdef HOST_PTHREAD_MUTEX
    if (pause_commit) {
        CHECK(sem_post(&commit_started) == 0);
        wait_for_signal(&resume_commit);
    }
#endif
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

#ifdef HOST_PTHREAD_MUTEX
static void *persist_calibration(void *manager)
{
    calibration_manager_tick(manager, now_us);
    return NULL;
}

static int test_snapshot_during_commit(void)
{
    calibration_manager_t manager;
    memcpy(saved, v1, sizeof(v1));
    has_saved = true;
    CHECK(calibration_manager_init(&manager, true) == ESP_OK);
    turn(&manager, 90.0, 0.0);
    calibration_snapshot_t expected, actual;
    calibration_manager_get(&manager, &expected);
    CHECK(expected.valid && expected.verified_this_boot && expected.data.sequence > 7);
    CHECK(fabs(expected.data.offset_x - 90.0) < 5.0 && commits == 0);

    /* Let the worker reach the slow NVS commit. It cannot complete until
     * the reader has obtained and checked the entire active RAM record. */
    now_us += APP_CALIBRATION_MIN_SAVE_INTERVAL_US;
    pause_commit = true;
    CHECK(sem_init(&commit_started, 0, 0) == 0);
    CHECK(sem_init(&resume_commit, 0, 0) == 0);
    pthread_t worker;
    CHECK(pthread_create(&worker, NULL, persist_calibration, &manager) == 0);
    wait_for_signal(&commit_started);
    calibration_manager_get(&manager, &actual);
    CHECK(memcmp(saved, v1, sizeof(v1)) == 0);
    CHECK(actual.valid && actual.verified_this_boot && actual.applied_at_us == expected.applied_at_us);
    CHECK(memcmp(&actual.data, &expected.data, sizeof(expected.data)) == 0);
    CHECK(sem_post(&resume_commit) == 0);
    CHECK(pthread_join(worker, NULL) == 0);
    CHECK(commits == 1 && memcmp(saved, &actual.data, sizeof(saved)) == 0);
    CHECK(sem_destroy(&commit_started) == 0 && sem_destroy(&resume_commit) == 0);
    vSemaphoreDelete(manager.lock);
    puts("PASS: navigation obtained the full current calibration while the NVS commit was paused.");
    return 0;
}
#endif

int main(int argc, char **argv)
{
#ifdef HOST_PTHREAD_MUTEX
    if (argc == 2 && strcmp(argv[1], "--concurrency") == 0) {
        return test_snapshot_during_commit();
    }
#else
    (void)argv;
#endif
    CHECK(argc == 1);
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

    vSemaphoreDelete(manager.lock);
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
    vSemaphoreDelete(manager.lock);
    CHECK(calibration_manager_init(&manager, true) == ESP_OK);
    calibration_manager_get(&manager, &snapshot);
    CHECK(!snapshot.valid);
    vSemaphoreDelete(manager.lock);
    CHECK(calibration_manager_init(&manager, false) == ESP_OK);
    turn(&manager, 90.0, 0.0);
    calibration_manager_get(&manager, &snapshot);
    CHECK(snapshot.valid && fabs(snapshot.data.offset_x - 90.0) < 5.0 && commits == 2);
    vSemaphoreDelete(manager.lock);
    puts("PASS: v1 restore, RAM update, flash cooldown, failed write and retry, "
         "reboot, tilt, genuine offset change, invalid checksum and RAM-only boot.");
    return 0;
}
