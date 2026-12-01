#include "gps_service.h"

#include <stdint.h>

#include "driver/uart.h"
#include "esp_log.h"
#include "esp_timer.h"

#include "app_config.h"
#include "gps_rmc.h"

static const char *TAG = "gps";

esp_err_t gps_service_init(void)
{
    /* UART is configured once here; the task below only reads complete lines
     * and publishes a latest-value snapshot, so navigation never waits for GPS. */
    const uart_config_t uart_config = {
        .baud_rate = APP_GPS_BAUD_RATE,
        .data_bits = UART_DATA_8_BITS,
        .parity = UART_PARITY_DISABLE,
        .stop_bits = UART_STOP_BITS_1,
        .flow_ctrl = UART_HW_FLOWCTRL_DISABLE,
        .source_clk = UART_SCLK_DEFAULT,
    };

    esp_err_t err = uart_param_config(APP_GPS_UART_PORT, &uart_config);
    if (err != ESP_OK) {
        return err;
    }
    err = uart_set_pin(APP_GPS_UART_PORT,
                       APP_GPS_TX_GPIO, APP_GPS_RX_GPIO,
                       UART_PIN_NO_CHANGE, UART_PIN_NO_CHANGE);
    if (err != ESP_OK) {
        return err;
    }
    err = uart_driver_install(APP_GPS_UART_PORT, 2048, 0, 0, NULL, 0);
    if (err == ESP_OK) {
        ESP_LOGI(TAG, "UART%d ready: TX=GPIO%d RX=GPIO%d %d baud",
                 (int)APP_GPS_UART_PORT, (int)APP_GPS_TX_GPIO,
                 (int)APP_GPS_RX_GPIO, APP_GPS_BAUD_RATE);
    }
    return err;
}

void gps_service_task(void *argument)
{
    /* A short UART timeout keeps this priority-5 task responsive without busy
     * spinning when no NMEA data is arriving. */
    QueueHandle_t output_queue = (QueueHandle_t)argument;
    if (output_queue == NULL) {
        ESP_LOGE(TAG, "GPS output queue is null");
        vTaskDelete(NULL);
        return;
    }

    gps_fix_t state = {0};
    xQueueOverwrite(output_queue, &state);

    char line[APP_GPS_LINE_MAX_LENGTH];
    size_t line_length = 0U;
    uint8_t rx_data[256];

    while (true) {
        const int received = uart_read_bytes(APP_GPS_UART_PORT,
                                             rx_data, sizeof(rx_data),
                                             pdMS_TO_TICKS(20));
        for (int i = 0; i < received; ++i) {
            const char character = (char)rx_data[i];
            if (character == '$') {
                line_length = 0U;
                line[line_length++] = character;
                continue;
            }
            if (character == '\r') {
                continue;
            }
            if (character == '\n') {
                if (line_length > 0U) {
                    line[line_length] = '\0';
                    if (gps_rmc_parse(line, esp_timer_get_time(), &state)) {
                        xQueueOverwrite(output_queue, &state);
                        ESP_LOGD(TAG, "RMC #%lu %s lat=%.6f lon=%.6f",
                                 (unsigned long)state.rmc_count,
                                 state.valid ? "FIX" : "NOFIX",
                                 state.latitude_deg, state.longitude_deg);
                    }
                }
                line_length = 0U;
                continue;
            }

            if (line_length < sizeof(line) - 1U) {
                line[line_length++] = character;
            } else {
                line_length = 0U;
            }
        }
    }
}
