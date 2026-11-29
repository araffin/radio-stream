document.addEventListener("DOMContentLoaded", () => {
  const audio = document.getElementById("radio-stream");
  const playPauseButton = document.querySelector('[name="play-pause"]');
  const playPauseButtonIcon = playPauseButton.querySelector("i.fas");
  const volumeControl = document.getElementById("volume-control");
  const volumeButton = document.querySelector('[name="mute"]');
  const volumeButtonIcon = volumeButton.querySelector("i.fas");
  const msg = document.getElementById("msg");

  const radioButtons = document.querySelectorAll('input[type="radio"]');

  // https://gist.github.com/JV-conseil/7063daeadf0041cb845d0ec22f8c418f
  // https://github.com/angelodlfrtr/radiotray
  // Define the radio station streams
  const radioStreams = {
    "france-info":
      "https://icecast.radiofrance.fr/franceinfo-hifi.aac?id=radiofrance",
    fip: "https://icecast.radiofrance.fr/fip-hifi.aac?id=radiofrance",
    rfi: "https://rfimonde64k.ice.infomaniak.ch/rfimonde-64.mp3",
    // 'france-culture': 'https://icecast.radiofrance.fr/franceculture-hifi.aac?id=radiofrance3'
  };

  let isPlaying = false;
  let currentVolume = 0.5;
  // True once the browser has actually started playback at least once.
  // Distinguishes "the user wants to listen" from an initial load failure.
  let playbackStarted = false;
  // Id of the active reconnect interval, or null if none is running.
  let reconnectInterval = null;

  // Start playback and only flip the UI state once the browser has
  // actually started playing. play() can be rejected (e.g. blocked
  // autoplay on the first visit, or while offline); in that case we
  // stay in the "play" state instead of showing a stale "pause" icon.
  const startPlayback = () => {
    audio
      .play()
      .then(() => {
        playbackStarted = true;
        playPauseButtonIcon.classList.remove("fa-play");
        playPauseButtonIcon.classList.add("fa-pause");
        isPlaying = true;
        // Change page title to show the current station
        const selectedRadioButton = document.querySelector(
          'input[type="radio"]:checked',
        );
        document.title = `${selectedRadioButton.labels[0].innerText} - Radio Player`;
      })
      .catch(() => {
        // Play was rejected (blocked autoplay, offline, broken resource):
        // keep the "play" icon and let the user (or the reconnect loop) retry.
      });
  };

  // Function to update the audio source based on the selected radio button
  function updateAudioSource() {
    const selectedRadioButton = document.querySelector(
      'input[type="radio"]:checked',
    );
    if (selectedRadioButton) {
      audio.src = radioStreams[selectedRadioButton.value];
      if (!isPlaying) {
        playPauseButton.click();
      } else {
        audio.play().catch(() => {
          // The new stream failed to load; the "error" handler below
          // shows the reconnect state if the user has started playback.
        });
      }
    }
  }

  // Add event listeners to the radio buttons
  radioButtons.forEach((button) => {
    button.addEventListener("change", updateAudioSource);
  });

  // Initialize the audio source with the default selected radio button
  updateAudioSource();

  // Play/Pause button event listener
  playPauseButton.addEventListener("click", () => {
    if (isPlaying) {
      audio.pause();
      playPauseButtonIcon.classList.remove("fa-pause");
      playPauseButtonIcon.classList.add("fa-play");
      isPlaying = false;
    } else {
      if (audio.error) {
        // The resource is in a broken state (e.g. the stream failed while
        // paused); play() would just reject, so force a fresh load first.
        audio.load();
      }
      startPlayback();
    }
  });

  // Volume control event listener
  volumeControl.addEventListener("input", () => {
    const volume = parseFloat(volumeControl.value);
    audio.volume = currentVolume = volume;
    adjustVolumeIcon(volume);
  });

  volumeButton.addEventListener("click", () => {
    if (audio.volume > 0) {
      adjustVolumeIcon(0);
      audio.volume = 0;
      volumeControl.value = 0;
    } else {
      adjustVolumeIcon(currentVolume);
      audio.volume = currentVolume;
      volumeControl.value = currentVolume;
    }
  });

  // Function to adjust the volume icon
  function adjustVolumeIcon(volume) {
    if (volume === 0) {
      volumeButtonIcon.classList.remove("fa-volume-down");
      volumeButtonIcon.classList.add("fa-volume-off");
    } else {
      volumeButtonIcon.classList.remove("fa-volume-off");
      volumeButtonIcon.classList.add("fa-volume-down");
    }
  }

  window.addEventListener("online", () => {
    if (isPlaying) {
      reconnectStream();
    }
  });
  window.addEventListener("offline", () => {
    if (isPlaying) {
      msg.classList.remove("hidden");
    }
  });

  const reconnectStream = () => {
    if (reconnectInterval) {
      // Already retrying; a second interval would never be cleared.
      return;
    }
    const intervalId = setInterval(() => {
      if (!window.navigator.onLine) {
        // console.log("Still offline...");
        return;
      }

      if (audio.paused || audio.error) {
        // Reset the element and try again. startPlayback() keeps the UI
        // in the "play" state if this attempt is rejected as well.
        audio.load();
        playPauseButtonIcon.classList.remove("fa-pause");
        playPauseButtonIcon.classList.add("fa-play");
        isPlaying = false;
        startPlayback();
      } else {
        msg.classList.add("hidden");
        clearInterval(intervalId);
        reconnectInterval = null;
      }
    }, 2000); // Try to reconnect every 2 seconds
    reconnectInterval = intervalId;
  };

  audio.addEventListener("error", () => {
    if (!playbackStarted) {
      // Initial load failed before the user started playback: do not
      // show the reconnect state (the "offline" handler does the same).
      return;
    }
    msg.classList.remove("hidden");
    reconnectStream();
  });

  // Fetch currently playing song information (if available)
  // This example assumes a simple JSON endpoint
  // function fetchCurrentlyPlaying() {
  //     // Replace with actual endpoint URL
  //     fetch('https://example.com/currently-playing')
  //         .then(response => response.json())
  //         .then(data => currentlyPlaying.innerText = data.currentSong);
  // }

  // Optional: Fetch currently playing song information at intervals
  // let fetchInterval = setInterval(fetchCurrentlyPlaying, 3000);
});
