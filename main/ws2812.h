#pragma once

#include <stdint.h>
#include "esp_err.h"

/* Owned by the UI task. Frame zero clears the strip. ESP_ERR_INVALID_STATE
 * from show means the channel could not be stopped safely; retire this output. */
esp_err_t ws2812_init(void);
esp_err_t ws2812_show_frame(uint8_t frame);
