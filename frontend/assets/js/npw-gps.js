window.NPW_GPS = {
  getCurrentPosition(options = {}) {
    return new Promise((resolve, reject) => {
      if (!window.isSecureContext) {
        reject(new Error('GPS requires a secure HTTPS connection. Open Naija Poll Watch using its https:// address.'));
        return;
      }

      if (!navigator.geolocation) {
        reject(new Error('Chrome location services are unavailable. Please update Chrome and try again.'));
        return;
      }

      let watchId = null;
      let timer = null;
      let bestPosition = null;
      let finished = false;

      const cleanup = () => {
        if (watchId !== null) navigator.geolocation.clearWatch(watchId);
        if (timer !== null) clearTimeout(timer);
      };

      const finish = (position) => {
        if (finished) return;
        finished = true;
        cleanup();
        resolve({
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          accuracy: position.coords.accuracy,
          capturedAt: new Date(position.timestamp).toISOString()
        });
      };

      const fail = (message, code) => {
        if (finished) return;
        finished = true;
        cleanup();
        const error = new Error(message);
        if (code) error.code = code;
        reject(error);
      };

      const messages = {
        1: 'Location permission is blocked. In Chrome, allow Location for this website and try again.',
        2: 'Your phone is not providing a location. Turn on Location and Google Location Accuracy, then try outdoors.',
        3: 'Chrome did not receive a GPS fix. Turn on phone Location, disable Battery Saver temporarily, and try near a window or outdoors.'
      };

      try {
        watchId = navigator.geolocation.watchPosition(
          position => {
            const accuracy = Number(position.coords.accuracy);
            if (!Number.isFinite(position.coords.latitude) ||
                !Number.isFinite(position.coords.longitude) ||
                !Number.isFinite(accuracy)) return;

            if (!bestPosition || accuracy < bestPosition.coords.accuracy) {
              bestPosition = position;
            }

            // A fix within 100 metres is sufficiently useful for an initial report.
            if (accuracy <= 100) finish(position);
          },
          error => {
            if (bestPosition) {
              finish(bestPosition);
            } else {
              fail(messages[error.code] || 'Unable to detect your phone location. Check Location settings and try again.', error.code);
            }
          },
          {
            enableHighAccuracy: true,
            maximumAge: 120000,
            timeout: 45000,
            ...options
          }
        );

        timer = setTimeout(() => {
          if (bestPosition) {
            finish(bestPosition);
          } else {
            fail('No location fix received from Chrome after 45 seconds. Check that phone Location and Google Location Accuracy are on, then retry.', 3);
          }
        }, 45000);
      } catch (error) {
        fail(error.message || 'Chrome could not start location detection.');
      }
    });
  }
};
