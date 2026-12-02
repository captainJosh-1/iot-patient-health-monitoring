#include "sensors_temp.h"
#include <DHT.h>

#if __has_include("config.h")
#include "config.h"
#else
#include "config.example.h"
#endif

// Initialize DHT11 digital temperature sensor on PIN_TEMP_SENSOR (GPIO4 / D2)
static DHT dht(PIN_TEMP_SENSOR, DHT11);

static unsigned long lastSampleTime = 0;
static float currentTemp = DEVICE_DISCONNECTED_C;
static bool connected = false;
static bool valid = false;

void initTemperatureSensor() {
  dht.begin();
  lastSampleTime = millis();
  currentTemp = DEVICE_DISCONNECTED_C;
  connected = false;
  valid = false;
}

void updateTemperatureSensor() {
  unsigned long now = millis();

  // Read DHT11 every TEMP_SAMPLE_INTERVAL_MS (3000 ms, respecting DHT11 1-2s minimum interval)
  if (now - lastSampleTime < TEMP_SAMPLE_INTERVAL_MS) {
    return;
  }
  lastSampleTime = now;

  float tempC = dht.readTemperature();

  // Treat NaN or out-of-range readings as disconnected without blocking pulse or cloud uploads
  if (isnan(tempC) || tempC < TEMP_MIN_VALID || tempC > TEMP_MAX_VALID) {
    connected = false;
    valid = false;
    currentTemp = DEVICE_DISCONNECTED_C;
  } else {
    connected = true;
    valid = true;
    currentTemp = tempC;
  }
}

float getLatestTemperature() {
  return currentTemp;
}

bool isTemperatureValid() {
  return valid;
}

bool isTemperatureConnected() {
  return connected;
}
