#pragma once

#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

#define RMT_CLK_SRC_DEFAULT 1
#define GPIO_NUM_6 6
typedef void *rmt_channel_handle_t;
typedef void *rmt_encoder_handle_t;
typedef struct {
    int clk_src, gpio_num;
    size_t mem_block_symbols, trans_queue_depth;
    uint32_t resolution_hz;
} rmt_tx_channel_config_t;
typedef struct {
    struct { unsigned level0, duration0, level1, duration1; } bit0, bit1;
    struct { unsigned msb_first; } flags;
} rmt_bytes_encoder_config_t;
typedef struct {
    struct { unsigned queue_nonblocking, eot_level; } flags;
} rmt_transmit_config_t;
esp_err_t rmt_new_bytes_encoder(const rmt_bytes_encoder_config_t *, rmt_encoder_handle_t *);
esp_err_t rmt_new_tx_channel(const rmt_tx_channel_config_t *, rmt_channel_handle_t *);
esp_err_t rmt_del_encoder(rmt_encoder_handle_t);
esp_err_t rmt_enable(rmt_channel_handle_t);
esp_err_t rmt_transmit(rmt_channel_handle_t, rmt_encoder_handle_t, const void *, size_t,
                       const rmt_transmit_config_t *);
esp_err_t rmt_tx_wait_all_done(rmt_channel_handle_t, int timeout_ms);
esp_err_t rmt_disable(rmt_channel_handle_t);
