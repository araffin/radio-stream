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
  // True while a play() request is in flight (stream still buffering).
  let playPending = false;
  // Incremented on every play attempt so the outcome of a superseded
  // request (station switch, pause, reconnect reset) is ignored.
  let playRequestId = 0;
  let currentVolume = 0.5;
  // True once the browser has actually started playback at least once.
  // Distinguishes "the user wants to listen" from an initial load failure.
  let playbackStarted = false;
  // Id of the active reconnect interval, or null if none is running.
  let reconnectInterval = null;

  const ICON_PLAY = "fa-play";
  const ICON_PAUSE = "fa-pause";
  const ICON_SPINNER = "fa-spinner";
  const ICON_SPIN = "fa-spin";

  // Set the play/pause button icon to "play", "pause" or "loading".
  function setButtonIcon(state) {
    playPauseButtonIcon.classList.remove(
      ICON_PLAY,
      ICON_PAUSE,
      ICON_SPINNER,
      ICON_SPIN,
    );
    if (state === "loading") {
      playPauseButtonIcon.classList.add(ICON_SPINNER, ICON_SPIN);
    } else if (state === "pause") {
      playPauseButtonIcon.classList.add(ICON_PAUSE);
    } else {
      playPauseButtonIcon.classList.add(ICON_PLAY);
    }
  }

  // Start playback, showing a spinner until the stream is actually
  // playing. play() can be rejected (e.g. blocked autoplay on the first
  // visit, or while offline); in that case we go back to the "play" icon
  // instead of showing a stale "pause" icon.
  const startPlayback = () => {
    // A superseded request (station switch, pause, reconnect reset)
    // settles later; ignore its outcome.
    const requestId = ++playRequestId;
    playPending = true;
    setButtonIcon("loading");
    audio
      .play()
      .then(() => {
        if (requestId !== playRequestId) return;
        playPending = false;
        playbackStarted = true;
        isPlaying = true;
        setButtonIcon("pause");
        // Change page title to show the current station
        const selectedRadioButton = document.querySelector(
          'input[type="radio"]:checked',
        );
        document.title = `${selectedRadioButton.labels[0].innerText} - Radio Player`;
      })
      .catch(() => {
        // Play was rejected (blocked autoplay, offline, broken resource,
        // or the user paused while buffering): back to the "play" icon.
        if (requestId !== playRequestId) return;
        playPending = false;
        isPlaying = false;
        setButtonIcon("play");
      });
  };

  // Function to update the audio source based on the selected radio button
  function updateAudioSource() {
    const selectedRadioButton = document.querySelector(
      'input[type="radio"]:checked',
    );
    if (selectedRadioButton) {
      audio.src = radioStreams[selectedRadioButton.value];
      if (!isPlaying && !playPending) {
        playPauseButton.click();
      } else {
        // Switching stations while playing (or while a previous stream is
        // still buffering) restarts playback on the new stream; the
        // spinner shows until it is live. If it fails to load, the
        // "error" handler below takes over.
        startPlayback();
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
    if (isPlaying || playPending) {
      // audio.pause() also cancels an in-flight buffering request; its
      // rejected promise is ignored via playRequestId.
      audio.pause();
      isPlaying = false;
      setButtonIcon("play");
    } else {
      if (audio.error) {
        // The resource is in a broken state (e.g. the stream failed while
        // paused); play() would just reject, so force a fresh load first.
        audio.load();
      }
      startPlayback();
    }
  });

  // While the stream buffers mid-playback (station switch, network
  // stall), show the spinner; the pause icon comes back when the media
  // actually plays again.
  audio.addEventListener("waiting", () => {
    if (isPlaying) {
      setButtonIcon("loading");
    }
  });
  audio.addEventListener("playing", () => {
    if (isPlaying) {
      setButtonIcon("pause");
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
        // Reset the element and try again; the spinner shows while the
        // attempt buffers, and startPlayback() falls back to the "play"
        // icon if the attempt is rejected as well.
        audio.load();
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
  // FIP: https://api.radiofrance.fr/livemeta/pull/7
  // France info: https://api.radiofrance.fr/livemeta/pull/2
  // (see some more info: https://www.radiofrance.fr/transistor/live/2)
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
