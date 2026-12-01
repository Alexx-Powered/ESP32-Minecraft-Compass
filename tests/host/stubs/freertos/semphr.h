#pragma once
#ifdef HOST_PTHREAD_MUTEX
#include <pthread.h>
#include <stdlib.h>
#include "freertos/FreeRTOS.h"

typedef pthread_mutex_t *SemaphoreHandle_t;
static inline SemaphoreHandle_t xSemaphoreCreateMutex(void)
{
    SemaphoreHandle_t mutex = malloc(sizeof(*mutex));
    if (mutex && pthread_mutex_init(mutex, NULL) != 0) {
        free(mutex);
        return NULL;
    }
    return mutex;
}
static inline int xSemaphoreTake(SemaphoreHandle_t mutex, unsigned timeout)
{
    /* The calibration manager only requests indefinite waits. */
    if (timeout != portMAX_DELAY) abort();
    return pthread_mutex_lock(mutex) == 0;
}
static inline void xSemaphoreGive(SemaphoreHandle_t mutex)
{
    if (pthread_mutex_unlock(mutex) != 0) abort();
}
static inline void vSemaphoreDelete(SemaphoreHandle_t mutex)
{
    if (pthread_mutex_destroy(mutex) != 0) abort();
    free(mutex);
}
#else
typedef void *SemaphoreHandle_t;
static inline SemaphoreHandle_t xSemaphoreCreateMutex(void) { return (void *)1; }
static inline int xSemaphoreTake(SemaphoreHandle_t mutex, unsigned timeout)
{
    (void)mutex;
    (void)timeout;
    return 1;
}
static inline void xSemaphoreGive(SemaphoreHandle_t mutex) { (void)mutex; }
static inline void vSemaphoreDelete(SemaphoreHandle_t mutex) { (void)mutex; }
#endif
