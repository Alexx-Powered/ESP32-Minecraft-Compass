#include "ws2812.h"

#include <stdbool.h>

#include "app_config.h"
#include "compass_frames.h"
#include "driver/rmt_tx.h"
#include "esp_rom_sys.h"
#include "soc/soc_caps.h"

/* At 10 MHz a high/low pair is 0.3/0.9 us for zero and 0.9/0.3 us
 * for one. Preserve the original WS2812 timing and 280 us low latch. */
#define SHORT_PULSE_TICKS (3U * APP_WS2812_RMT_RESOLUTION_HZ / 10000000U)
#define LONG_PULSE_TICKS  (9U * APP_WS2812_RMT_RESOLUTION_HZ / 10000000U)
#define FRAME_TIMEOUT_MS 40
#define LATCH_US 280U

static rmt_channel_handle_t channel;
static rmt_encoder_handle_t encoder;
static uint8_t pixels[COMPASS_LED_COUNT * 3U];
static bool usable;

esp_err_t ws2812_init(void)
{
    const rmt_tx_channel_config_t tx = {
        .clk_src = RMT_CLK_SRC_DEFAULT,
        .gpio_num = APP_WS2812_GPIO,
        .mem_block_symbols = SOC_RMT_MEM_WORDS_PER_CHANNEL,
        .resolution_hz = APP_WS2812_RMT_RESOLUTION_HZ,
        .trans_queue_depth = 1,
    };
    const rmt_bytes_encoder_config_t bytes = {
        .bit0 = {.level0 = 1, .duration0 = SHORT_PULSE_TICKS, .duration1 = LONG_PULSE_TICKS},
        .bit1 = {.level0 = 1, .duration0 = LONG_PULSE_TICKS, .duration1 = SHORT_PULSE_TICKS},
        .flags.msb_first = 1,
    };
    esp_err_t err = rmt_new_bytes_encoder(&bytes, &encoder);
    if (err != ESP_OK) {
        return err;
    }
    err = rmt_new_tx_channel(&tx, &channel);
    if (err != ESP_OK) {
        rmt_del_encoder(encoder);
        return err;
    }
    usable = true;
    return ESP_OK;
}

static uint8_t brightness(uint8_t component)
{
    return (uint8_t)(((uint16_t)component * APP_WS2812_BRIGHTNESS_PERCENT + 50U) / 100U);
}

esp_err_t ws2812_show_frame(uint8_t frame)
{
    if (!usable) {
        return ESP_ERR_INVALID_STATE;
    }
    if (frame > COMPASS_FRAME_COUNT) {
        return ESP_ERR_INVALID_ARG;
    }
    for (unsigned led = 0; led < COMPASS_LED_COUNT; ++led) {
        uint32_t rgb = frame ? COMPASS_LED_FRAMES[frame - 1U][led] : 0;
        pixels[led * 3U] = brightness((uint8_t)(rgb >> 8));
        pixels[led * 3U + 1U] = brightness((uint8_t)(rgb >> 16));
        pixels[led * 3U + 2U] = brightness((uint8_t)rgb);
    }

    esp_err_t err = rmt_enable(channel);
    if (err != ESP_OK) {
        return err;
    }
    const rmt_transmit_config_t tx = {.flags.queue_nonblocking = 1};
    err = rmt_transmit(channel, encoder, pixels, sizeof(pixels), &tx);
    if (err == ESP_OK) {
        err = rmt_tx_wait_all_done(channel, FRAME_TIMEOUT_MS);
        if (err == ESP_OK) {
            esp_rom_delay_us(LATCH_US); /* EOT holds the pin low. */
        }
    }
    /* S3 supports hardware async stop. It retires an interrupted descriptor
     * into the done queue. Drain it before letting the next frame use pixels. */
    if (rmt_disable(channel) != ESP_OK ||
        (err != ESP_OK && rmt_tx_wait_all_done(channel, 0) != ESP_OK)) {
        usable = false;
        return ESP_ERR_INVALID_STATE;
    }
    return err;
}
