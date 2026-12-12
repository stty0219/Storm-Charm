/*
 * Storm Charm Zephyr bring-up: read the BME280 every 2 s and print one CSV line,
 * in the same format as the Arduino bring-up so the two can be compared:
 *
 *   ms,temperature_C,humidity_pct,pressure_hPa
 *
 * Output goes to the board's USB CDC ACM serial port (the xiao_ble default console).
 * This is a hardware check only; it does not implement the data format spec.
 */

#include <stdint.h>
#include <zephyr/kernel.h>
#include <zephyr/device.h>
#include <zephyr/devicetree.h>
#include <zephyr/drivers/sensor.h>
#include <zephyr/sys/printk.h>

#define SAMPLE_PERIOD_MS 2000

static const struct device *const bme = DEVICE_DT_GET(DT_NODELABEL(bme280));

/* Print a value given in hundredths, e.g. -123 -> "-1.23". */
static void print_centi(int32_t centi)
{
	if (centi < 0) {
		printk("-");
		centi = -centi;
	}
	printk("%d.%02d", centi / 100, centi % 100);
}

int main(void)
{
	/* Give the host a moment to open the USB serial port before the first lines. */
	k_sleep(K_SECONDS(2));

	if (!device_is_ready(bme)) {
		printk("BME280 not ready (check wiring, address 0x76, I2C pins D4/D5)\n");
		return 0;
	}

	printk("ms,temperature_C,humidity_pct,pressure_hPa\n");

	while (1) {
		struct sensor_value temp, hum, press;
		int rc = sensor_sample_fetch(bme);

		if (rc == 0) {
			rc = sensor_channel_get(bme, SENSOR_CHAN_AMBIENT_TEMP, &temp);
		}
		if (rc == 0) {
			rc = sensor_channel_get(bme, SENSOR_CHAN_HUMIDITY, &hum);
		}
		if (rc == 0) {
			rc = sensor_channel_get(bme, SENSOR_CHAN_PRESS, &press);
		}

		if (rc != 0) {
			printk("%u,read failed: %d\n", k_uptime_get_32(), rc);
		} else {
			/* Zephyr units: temp in degC, humidity in %, pressure in kPa.
			 * milli-degC / 10 = centi-degC; milli-kPa = Pa = centi-hPa. */
			int32_t temp_centi = (int32_t)(sensor_value_to_milli(&temp) / 10);
			int32_t hum_centi = (int32_t)(sensor_value_to_milli(&hum) / 10);
			int32_t press_pa = (int32_t)sensor_value_to_milli(&press);

			printk("%u,", k_uptime_get_32());
			print_centi(temp_centi);
			printk(",");
			print_centi(hum_centi);
			printk(",");
			print_centi(press_pa); /* Pa in hundredths of hPa */
			printk("\n");
		}

		k_sleep(K_MSEC(SAMPLE_PERIOD_MS));
	}
	return 0;
}
