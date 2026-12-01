#pragma once
#include "freertos/FreeRTOS.h"
typedef void *QueueHandle_t;
int xQueueReceive(QueueHandle_t queue, void *item, unsigned ticks);
