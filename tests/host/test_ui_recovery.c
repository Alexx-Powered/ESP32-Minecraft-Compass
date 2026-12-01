/* Run the production UI task against a scripted clock and peripheral drivers. */
#include <setjmp.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "app_types.h"
#include "compass_frames.h"
#include "driver/rmt_tx.h"
#include "esp_random.h"
#include "esp_rom_sys.h"
#include "esp_timer.h"
#include "ui_service.h"
#include "ws2812.h"

#define CHECK(x) do { if (!(x)) { fprintf(stderr, "%d: %s\n", __LINE__, #x); abort(); } } while (0)

static jmp_buf finish;
static int64_t now_us, abort_us;
static unsigned frame, submitted, completed, timed_out, drained, latch_count;
static bool enabled, in_flight, abandoned;
static const uint8_t *payload;
static uint8_t submitted_bytes[3 * COMPASS_LED_COUNT];
static unsigned probes, closed, oled_frames, after_restore;
static char channel, encoder, panel;

int64_t esp_timer_get_time(void) { return now_us; }
uint32_t esp_random(void) { return 123U; }
void vTaskDelete(void *task) { (void)task; abort(); }

int xQueueReceive(QueueHandle_t queue, void *item, unsigned ticks)
{
    CHECK(queue && ticks == 20);
    now_us += 20000;
    if (abandoned) CHECK(memcmp(payload, submitted_bytes, sizeof(submitted_bytes)) == 0);
    if (now_us > 20000000) longjmp(finish, 1);
    ui_snapshot_t *snapshot = item;
    memset(snapshot, 0, sizeof(*snapshot));
    frame = 1U + (unsigned)((now_us / 100000) % 2);
    snapshot->status = (uint8_t)frame;
    return pdTRUE;
}

esp_err_t rmt_new_bytes_encoder(const rmt_bytes_encoder_config_t *config, rmt_encoder_handle_t *result)
{
    CHECK(config->flags.msb_first);
    CHECK(config->bit0.level0 == 1 && config->bit0.level1 == 0);
    CHECK(config->bit1.level0 == 1 && config->bit1.level1 == 0);
    CHECK(config->bit0.duration0 == 3 && config->bit0.duration1 == 9);
    CHECK(config->bit1.duration0 == 9 && config->bit1.duration1 == 3);
    *result = &encoder;
    return ESP_OK;
}
esp_err_t rmt_new_tx_channel(const rmt_tx_channel_config_t *config, rmt_channel_handle_t *result)
{
    CHECK(config->gpio_num == 6 && config->resolution_hz == 10000000);
    CHECK(config->trans_queue_depth == 1);
    *result = &channel;
    return ESP_OK;
}
esp_err_t rmt_del_encoder(rmt_encoder_handle_t handle) { (void)handle; abort(); }
esp_err_t rmt_enable(rmt_channel_handle_t handle)
{
    CHECK(handle == &channel && !enabled && !in_flight && !abandoned);
    enabled = true;
    return ESP_OK;
}
esp_err_t rmt_transmit(rmt_channel_handle_t h, rmt_encoder_handle_t enc, const void *data,
                       size_t count, const rmt_transmit_config_t *config)
{
    CHECK(h == &channel && enc == &encoder && enabled && !in_flight);
    CHECK(config->flags.queue_nonblocking && !config->flags.eot_level);
    CHECK(count == sizeof(submitted_bytes));
    payload = data;
    memcpy(submitted_bytes, data, count);
    for (unsigned i = 0; i < COMPASS_LED_COUNT; ++i) {
        uint32_t rgb = frame ? COMPASS_LED_FRAMES[frame - 1][i] : 0;
        const unsigned shifts[] = {8, 16, 0};
        for (unsigned j = 0; j < 3; ++j) {
            CHECK(payload[3 * i + j] == ((((rgb >> shifts[j]) & 255U) * 30U + 50U) / 100U));
        }
    }
    ++submitted;
    in_flight = true;
    return ESP_OK;
}
esp_err_t rmt_tx_wait_all_done(rmt_channel_handle_t h, int timeout_ms)
{
    CHECK(h == &channel && in_flight);
    if (timeout_ms == 0) {
        CHECK(!enabled && !abandoned);
        ++drained;
    } else {
        CHECK(enabled && timeout_ms > 0 && timeout_ms <= 40);
        if (submitted == 3 || now_us >= 8000000) {
            ++timed_out;
            return ESP_ERR_TIMEOUT;
        }
        ++completed;
    }
    in_flight = false;
    return ESP_OK;
}
void esp_rom_delay_us(uint32_t us) { CHECK(us >= 280 && !in_flight); ++latch_count; }
esp_err_t rmt_disable(rmt_channel_handle_t h)
{
    CHECK(h == &channel && enabled);
    if (in_flight && now_us >= 8000000) {
        abandoned = true;
        abort_us = now_us;
        return ESP_FAIL;
    }
    enabled = false;
    return ESP_OK;
}

oled_display_t *oled_display_create(void)
{
    ++probes;
    return now_us >= 8000000 ? (oled_display_t *)&panel : NULL;
}
void oled_display_destroy(oled_display_t *display) { CHECK(display == (void *)&panel); ++closed; }
esp_err_t oled_display_clear(oled_display_t *display) { CHECK(display == (void *)&panel); return ESP_OK; }
esp_err_t oled_display_draw_text(oled_display_t *display, int x, int y, const char *text,
                                 uint8_t scale, bool on)
{
    CHECK(display == (void *)&panel && x >= 0 && y >= 0 && text && scale && on);
    return ESP_OK;
}
esp_err_t oled_display_flush(oled_display_t *display)
{
    CHECK(display == (void *)&panel);
    if (now_us >= 12000000 && now_us < 16000000) return ESP_FAIL;
    ++oled_frames;
    if (closed) ++after_restore;
    return ESP_OK;
}

int main(void)
{
    ui_task_config_t config = {.snapshot_queue = &panel, .i2c_mutex = &panel};
    if (setjmp(finish) == 0) ui_service_task(&config);
    CHECK(completed > 10 && latch_count == completed);
    CHECK(timed_out == 2 && drained == 1 && abandoned && abort_us >= 8000000);
    CHECK(submitted == completed + timed_out && ws2812_show_frame(2) == ESP_ERR_INVALID_STATE);
    CHECK(probes == 3 && closed == 1 && oled_frames > 10 && after_restore > 5);
    puts("PASS: GRB output, bounded RMT wait, abort/retry, buffer quarantine and OLED reconnect.");
    return 0;
}
