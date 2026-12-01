#include "calibration.h"

#include <inttypes.h>
#include <math.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

#include "esp_log.h"
#include "esp_timer.h"
#include "freertos/task.h"
#include "nvs.h"

#include "app_config.h"

static const char *TAG = "calibration";
static const char *NVS_NAMESPACE = "mc_compass";
static const char *NVS_KEY = "cal2d";

typedef char v1_record_must_be_52_bytes[sizeof(calibration_data_t) == 52 ? 1 : -1];
typedef char v1_checksum_must_be_at_48[offsetof(calibration_data_t, checksum) == 48 ? 1 : -1];

static uint32_t record_checksum(const calibration_data_t *record)
{
    /* Store a versioned, self-checking blob so a torn/old NVS write cannot
     * replace a trusted calibration at boot. */
    calibration_data_t copy = *record;
    copy.checksum = 0U;

    const uint8_t *bytes = (const uint8_t *)&copy;
    uint32_t hash = 2166136261UL;
    for (size_t i = 0; i < offsetof(calibration_data_t, checksum); ++i) {
        hash ^= bytes[i];
        hash *= 16777619UL;
    }
    return hash;
}

static void finalize_record(calibration_data_t *record)
{
    record->magic = CALIBRATION_RECORD_MAGIC;
    record->version = CALIBRATION_RECORD_VERSION;
    record->size = (uint16_t)sizeof(*record);
    record->checksum = record_checksum(record);
}

static bool record_is_valid(const calibration_data_t *record)
{
    /* Integrity checks are followed by finite-value and quality bounds; the
     * compass falls back to identity calibration if any guard fails. */
    if (record == NULL || record->magic != CALIBRATION_RECORD_MAGIC ||
        record->version != CALIBRATION_RECORD_VERSION ||
        record->size != sizeof(*record) ||
        record->checksum != record_checksum(record)) {
        return false;
    }

    const float values[] = {
        record->offset_x, record->offset_y,
        record->m00, record->m01, record->m10, record->m11,
        record->confidence, record->axis_ratio, record->radial_cv,
    };
    for (size_t i = 0; i < sizeof(values) / sizeof(values[0]); ++i) {
        if (!isfinite(values[i])) {
            return false;
        }
    }

    const float determinant = record->m00 * record->m11 -
                              record->m01 * record->m10;
    return fabsf(record->offset_x) < 5000.0f &&
           fabsf(record->offset_y) < 5000.0f &&
           fabsf(record->m00) < 10.0f &&
           fabsf(record->m01) < 10.0f &&
           fabsf(record->m10) < 10.0f &&
           fabsf(record->m11) < 10.0f &&
           determinant > 0.01f && determinant < 100.0f &&
           record->confidence >= 0.70f && record->confidence <= 1.0f &&
           record->axis_ratio >= 1.0f &&
           record->axis_ratio <= 4.0f &&
           record->radial_cv >= 0.0f &&
           record->radial_cv <= 0.20f;
}

static calibration_data_t identity_record(void)
{
    calibration_data_t record = {
        .m00 = 1.0f,
        .m11 = 1.0f,
        .axis_ratio = 1.0f,
    };
    finalize_record(&record);
    return record;
}

static esp_err_t load_record(calibration_data_t *record)
{
    nvs_handle_t handle;
    esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READONLY, &handle);
    if (err != ESP_OK) {
        return err;
    }

    size_t size = sizeof(*record);
    err = nvs_get_blob(handle, NVS_KEY, record, &size);
    nvs_close(handle);
    if (err == ESP_OK && size != sizeof(*record)) {
        return ESP_ERR_INVALID_SIZE;
    }
    return err;
}

static esp_err_t save_record(const calibration_data_t *record)
{
    nvs_handle_t handle;
    esp_err_t err = nvs_open(NVS_NAMESPACE, NVS_READWRITE, &handle);
    if (err != ESP_OK) {
        return err;
    }

    err = nvs_set_blob(handle, NVS_KEY, record, sizeof(*record));
    if (err == ESP_OK) {
        err = nvs_commit(handle);
    }
    nvs_close(handle);
    return err;
}

esp_err_t calibration_manager_init(calibration_manager_t *manager,
                                   bool storage_available)
{
    /* Load the previous trusted transform before the background collector
     * starts, which keeps heading usable immediately after boot. */
    if (manager == NULL) {
        return ESP_ERR_INVALID_ARG;
    }

    memset(manager, 0, sizeof(*manager));
    manager->lock = xSemaphoreCreateMutex();
    if (manager->lock == NULL) {
        return ESP_ERR_NO_MEM;
    }

    manager->current = identity_record();
    manager->storage_available = storage_available;
    manager->applied_at_us = esp_timer_get_time();

    if (!storage_available) {
        ESP_LOGW(TAG, "NVS unavailable; starting with identity calibration");
        return ESP_OK;
    }

    calibration_data_t stored = {0};
    esp_err_t err = load_record(&stored);
    if (err == ESP_ERR_NVS_NOT_FOUND || err == ESP_ERR_NVS_NOT_INITIALIZED) {
        ESP_LOGI(TAG, "No saved 2D calibration; background collection enabled");
        return ESP_OK;
    }
    if (err != ESP_OK) {
        ESP_LOGW(TAG, "Calibration load failed: %s", esp_err_to_name(err));
        return ESP_OK;
    }
    if (!record_is_valid(&stored)) {
        ESP_LOGW(TAG, "Saved calibration failed integrity/quality checks");
        return ESP_OK;
    }

    manager->current = manager->persisted = stored;
    manager->have_persisted = true;
    manager->save_not_before_us = manager->applied_at_us +
                                  APP_CALIBRATION_MIN_SAVE_INTERVAL_US;
    manager->valid = true;
    ESP_LOGI(TAG,
             "Loaded calibration #%lu: confidence=%.3f axis=%.2f residual=%.3f",
             (unsigned long)stored.sequence, stored.confidence,
             stored.axis_ratio, stored.radial_cv);
    return ESP_OK;
}

void calibration_manager_get(calibration_manager_t *manager,
                             calibration_snapshot_t *snapshot)
{
    if (manager == NULL || snapshot == NULL) {
        return;
    }

    memset(snapshot, 0, sizeof(*snapshot));
    if (xSemaphoreTake(manager->lock, portMAX_DELAY) != pdTRUE) {
        return;
    }
    snapshot->data = manager->current;
    snapshot->valid = manager->valid;
    snapshot->verified_this_boot = manager->verified_this_boot;
    snapshot->applied_at_us = manager->applied_at_us;
    snapshot->coverage_percent = manager->coverage_percent;
    xSemaphoreGive(manager->lock);
}

void calibration_apply(const calibration_snapshot_t *snapshot,
                       float raw_x, float raw_y,
                       float *corrected_x, float *corrected_y)
{
    /* Hard-iron offset removal followed by the 2-D whitening matrix turns an
     * elliptical locus into a near-circle for atan2f(). */
    if (snapshot == NULL || corrected_x == NULL || corrected_y == NULL) {
        return;
    }

    const float centered_x = raw_x - snapshot->data.offset_x;
    const float centered_y = raw_y - snapshot->data.offset_y;
    *corrected_x = snapshot->data.m00 * centered_x +
                   snapshot->data.m01 * centered_y;
    *corrected_y = snapshot->data.m10 * centered_x +
                   snapshot->data.m11 * centered_y;
}

static float matrix_difference(const calibration_data_t *record,
                               const calibration_fit_model_t *model)
{
    float row_x = fmaxf(fabsf(record->m00 - model->m00), fabsf(record->m01 - model->m01));
    float row_y = fmaxf(fabsf(record->m10 - model->m10), fabsf(record->m11 - model->m11));
    return fmaxf(row_x, row_y);
}

static bool differs(const calibration_data_t *record, const calibration_fit_model_t *model)
{
    /* Small changes should not reset calibration age or repeatedly
     * write the same physical calibration. Units are mG and dimensionless. */
    return hypotf(record->offset_x - model->offset_x,
                  record->offset_y - model->offset_y) >
               1.0f + 0.018f * model->radius_mg ||
           matrix_difference(record, model) > 0.018f;
}

static bool tilt_can_explain_shift(const calibration_manager_t *manager,
                                   const calibration_fit_model_t *model)
{
    float projection = manager->fit.confirmed_projection_mg;
    if (projection <= 0.0f || matrix_difference(&manager->current, model) > 0.06f) {
        return false;
    }
    /* Holding a previously level board at angle beta displaces the observed
     * ellipse center by about |vertical field| sin(beta). A second turn in
     * that same pose repeats the shift without establishing new hard iron.
     * Compare in corrected coordinates; allow for uncalibrated Z and scale. */
    float dx = model->offset_x - manager->current.offset_x;
    float dy = model->offset_y - manager->current.offset_y;
    float shift = hypotf(model->m00 * dx + model->m01 * dy,
                         model->m10 * dx + model->m11 * dy);
    return shift <= 3.0f + 1.25f * projection;
}

static void apply_model(calibration_manager_t *manager,
                        const calibration_fit_model_t *model, int64_t now)
{
    if (manager->valid && !differs(&manager->current, model)) {
        if (xSemaphoreTake(manager->lock, portMAX_DELAY) == pdTRUE) {
            manager->verified_this_boot = true;
            xSemaphoreGive(manager->lock);
        }
        return;
    }
    if (manager->valid && tilt_can_explain_shift(manager, model)) {
        return;
    }
    calibration_data_t record = {
        .sequence = manager->current.sequence + 1U,
        .offset_x = model->offset_x, .offset_y = model->offset_y,
        .m00 = model->m00, .m01 = model->m01,
        .m10 = model->m10, .m11 = model->m11,
        .confidence = model->confidence,
        .axis_ratio = model->axis_ratio, .radial_cv = model->radial_cv,
    };
    finalize_record(&record);
    if (!record_is_valid(&record)) {
        return;
    }
    if (xSemaphoreTake(manager->lock, portMAX_DELAY) == pdTRUE) {
        manager->current = record;
        manager->applied_at_us = now;
        manager->valid = true;
        manager->verified_this_boot = true;
        xSemaphoreGive(manager->lock);
        manager->dirty = manager->storage_available &&
            (!manager->have_persisted || differs(&manager->persisted, model));
        ESP_LOGI(TAG, "Applied 2D calibration #%lu, axis %.2f, radial RMS %.3f",
                 (unsigned long)record.sequence, record.axis_ratio, record.radial_cv);
    }
}

void calibration_manager_tick(calibration_manager_t *manager, int64_t now_us)
{
    if (!manager || now_us < 0) {
        return;
    }
    calibration_fit_expire(&manager->fit, now_us);
    if (manager->coverage_percent != manager->fit.coverage_percent &&
        xSemaphoreTake(manager->lock, portMAX_DELAY) == pdTRUE) {
        manager->coverage_percent = (uint8_t)manager->fit.coverage_percent;
        xSemaphoreGive(manager->lock);
    }
    if (!manager->dirty || now_us < manager->save_not_before_us) {
        return;
    }
    esp_err_t err = save_record(&manager->current);
    if (err == ESP_OK) {
        manager->dirty = false;
        manager->persisted = manager->current;
        manager->have_persisted = true;
        manager->save_not_before_us = now_us + APP_CALIBRATION_MIN_SAVE_INTERVAL_US;
    } else {
        manager->save_not_before_us = now_us + APP_CALIBRATION_SAVE_RETRY_US;
        ESP_LOGW(TAG, "Calibration write deferred after %s", esp_err_to_name(err));
    }
}

void calibration_manager_ingest(calibration_manager_t *manager,
                                const mag_sample_t *sample, int64_t now_us)
{
    if (!manager || !sample) {
        return;
    }
    if (sample->timestamp_us >= 0 && sample->timestamp_us <= now_us &&
        now_us - sample->timestamp_us <= APP_MAG_STALE_AFTER_US) {
#ifdef CONFIG_COMPASS_CALIBRATION_TRACE
        printf("CALCSV,%" PRId64 ",%.3f,%.3f,%.3f\n",
               sample->timestamp_us, sample->x_mg, sample->y_mg, sample->z_mg);
#endif
        calibration_fit_model_t model;
        if (calibration_fit_push(&manager->fit, sample, &model)) {
            apply_model(manager, &model, now_us);
        }
    }
    calibration_manager_tick(manager, now_us);
}

void calibration_task(void *argument)
{
    calibration_task_config_t *config = argument;
    if (!config || !config->manager || !config->sample_queue) {
        ESP_LOGE(TAG, "Invalid calibration task configuration");
        vTaskDelete(NULL);
        return;
    }
    for (;;) {
        mag_sample_t sample;
        if (xQueueReceive(config->sample_queue, &sample, pdMS_TO_TICKS(250)) == pdTRUE) {
            calibration_manager_ingest(config->manager, &sample, esp_timer_get_time());
        } else {
            calibration_manager_tick(config->manager, esp_timer_get_time());
        }
    }
}
