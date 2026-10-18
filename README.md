# 🌦️ WeatherNode: Real-Time Weather & Air Quality Monitoring

WeatherNode is an IoT environmental monitor built on the **ESP32-S3**. It measures temperature, humidity and air quality, and streams the readings securely to the cloud, where you can follow them live from a phone or browser.

## 🚀 Live dashboard
**[hrishimanjrekar98.github.io/weather-monitoring-system](https://hrishimanjrekar98.github.io/weather-monitoring-system/)**

Sign in with your WeatherNode account to see your devices.

---

## ✨ Features

**Device**
- Temperature and humidity (DHT22) and air quality (MQ135) sensing
- Set up from the mobile app over Bluetooth: no cables or code changes needed
- Secure cloud connection (MQTT over TLS)
- Keeps readings while offline and uploads them when the connection returns
- Wireless firmware updates with automatic recovery if an update fails
- Watchdog-protected firmware that recovers from faults on its own
- Status LED, identify-me blink, and factory reset button

**Web dashboard**
- Account sign-up and sign-in, password reset, email verification
- Live readings with trend charts, comfort and air-quality indicators
- Fleet view with online/offline status for every device
- Remote controls: report interval, rename, identify, restart
- Alerts and event log, saved history and CSV export

**Mobile app (Android)**
- Bluetooth setup: Wi-Fi, cloud broker and report interval
- Device details and wireless firmware updates
- Live cloud dashboard, history and activity

---

## 🏗️ Technology
| Layer | Stack |
|---|---|
| Device | ESP32-S3, FreeRTOS, ESP-IDF |
| Connectivity | Bluetooth LE, Wi-Fi, MQTT over TLS |
| Cloud | HiveMQ Cloud, Firebase Authentication & Firestore |
| Web | HTML, CSS, JavaScript, Chart.js |
| Mobile | Kotlin, Jetpack Compose |

---

## 🔒 Source code
The device firmware and the mobile app are proprietary and not published in this repository. This repository hosts the public web dashboard only.

For product or collaboration enquiries, contact the author.

---

## 👨‍💻 Author
**Hrishikesh Manjrekar**
[GitHub Profile](https://github.com/hrishimanjrekar98)
