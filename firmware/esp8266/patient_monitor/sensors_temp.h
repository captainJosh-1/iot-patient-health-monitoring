#ifndef SENSORS_TEMP_H
#define SENSORS_TEMP_H

#include <Arduino.h>

/**
 * Initialize the DHT11 digital temperature sensor on pin D2 (GPIO4).
 */
void initTemperatureSensor();

/**
 * Non-blocking temperature measurement engine.
 * Called continuously in loop(); polls dht.readTemperature() every 3000 ms
 * (respecting the DHT11 1-2s minimum sampling interval).
 */
void updateTemperatureSensor();

/**
 * Returns the most recent valid Temperature in Degrees Celsius (°C).
 * Returns DEVICE_DISCONNECTED_C (-127.0f) if sensor is disconnected or invalid.
 */
float getLatestTemperature();

/**
 * Returns true if the most recent reading falls within valid bounds (TEMP_MIN_VALID to TEMP_MAX_VALID).
 */
bool isTemperatureValid();

/**
 * Returns true if the DHT11 sensor is responding with valid temperature readings.
 */
bool isTemperatureConnected();

#endif // SENSORS_TEMP_H
