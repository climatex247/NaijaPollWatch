window.NPW_GPS = {
  getCurrentPosition(options = {}) {
    return new Promise((resolve, reject) => {
      if (!window.isSecureContext) {
        reject(new Error('GPS requires a secure HTTPS connection. Open the official https:// site.'));
        return;
      }

      if (!navigator.geolocation) {
        reject(new Error('This browser does not support location services. Open Naija Poll Watch in Chrome.'));
        return;
      }

      const capture = settings => new Promise((done, fail) => {
        navigator.geolocation.getCurrentPosition(
          position => done({
            latitude: position.coords.latitude,
            longitude: position.coords.longitude,
            accuracy: position.coords.accuracy,
            capturedAt: new Date(position.timestamp).toISOString()
          }),
          error => {
            const messages = {
              1: 'Location permission is blocked. Allow Location for Naija Poll Watch in your browser site settings, then try again.',
              2: 'Your device could not determine a location. Turn on phone Location/GPS and try again outdoors.',
              3: 'Location is taking too long. Keep GPS on and try again.'
            };
            const failure = new Error(messages[error.code] || 'Unable to detect your location. Check your phone Location setting.');
            failure.code = error.code;
            fail(failure);
          },
          settings
        );
      });

      const highAccuracy = {
        enableHighAccuracy: true,
        timeout: 30000,
        maximumAge: 0,
        ...options
      };

      capture(highAccuracy).then(resolve).catch(error => {
        // A second, lower-power request lets Android use Wi-Fi/mobile-network
        // positioning when a fresh satellite fix is slow or unavailable.
        if (error.code === 1) {
          reject(error);
          return;
        }

        capture({
          enableHighAccuracy: false,
          ...options,
          enableHighAccuracy: false,
          timeout: 45000,
          maximumAge: 120000
        }).then(resolve).catch(fallbackError => {
          reject(fallbackError);
        });
      });
    });
  }
};
