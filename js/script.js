document.addEventListener("DOMContentLoaded", () => {
  const radioPlayer = document.querySelector(".radio-player");
  const audio = document.getElementById("radio-stream");
  const playPauseButton = document.querySelector('[name="play-pause"]');
  const playPauseButtonIcon = playPauseButton.querySelector("i.fas");
  const volumeControl = document.getElementById("volume-control");
  const volumeButton = document.querySelector('[name="mute"]');
  const volumeButtonIcon = volumeButton.querySelector("i.fas");
  const msg = document.getElementById("msg");
  const nowPlaying = document.getElementById("now-playing");
  const currentlyPlaying = document.getElementById("current-song");
  const currentArtist = document.getElementById("current-artist");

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

  // "Now playing" metadata from Radio France's livemeta API
  // (see https://www.radiofrance.fr/transistor/live/2).
  // RFI does not publish now-playing metadata.
  const nowPlayingSources = {
    "france-info": "https://api.radiofrance.fr/livemeta/pull/2",
    fip: "https://api.radiofrance.fr/livemeta/pull/7",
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
  // Incremented on every metadata fetch so a slow, superseded response
  // (e.g. the user switched station while it was in flight) is ignored.
  let nowPlayingFetchId = 0;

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
        // Refresh the "now playing" info now that playback is live
        fetchNowPlaying();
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
      // Let the CSS apply the selected station's brand color as the
      // player accent (play button, "now playing" bar).
      radioPlayer.dataset.station = selectedRadioButton.value;
      audio.src = radioStreams[selectedRadioButton.value];
      // The previous station's metadata no longer applies: clear it and
      // refetch right away (fetchNowPlaying() hides the block for stations
      // without a source, e.g. RFI, or while not playing).
      setNowPlaying(null, null);
      fetchNowPlaying();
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
      setNowPlaying(null, null);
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

  // The OS/browser can stop or resume playback behind our back (e.g.
  // another app takes over the audio focus on a phone). Keep the UI in
  // sync with what the media element is actually doing.
  function syncFromElement() {
    if (audio.paused && (isPlaying || playPending)) {
      // Stopped externally: back to the "ready to play" state. We do not
      // show the reconnect notice: the stream is not broken and nothing
      // is being retried.
      isPlaying = false;
      playPending = false;
      setButtonIcon("play");
      setNowPlaying(null, null);
    } else if (!audio.paused && !isPlaying && !playPending) {
      // Resumed externally (rare): catch the UI up.
      isPlaying = true;
      playbackStarted = true;
      setButtonIcon("pause");
      fetchNowPlaying();
    }
  }

  audio.addEventListener("pause", syncFromElement);
  audio.addEventListener("play", syncFromElement);
  // While the page is suspended (app switch on a phone) events may not
  // be delivered at all, so resync when it becomes visible again.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden) {
      syncFromElement();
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

  // Show or hide the "now playing" block (title + optional artist line).
  function setNowPlaying(title, artist) {
    if (!title) {
      nowPlaying.classList.add("hidden");
      return;
    }
    const changed = currentlyPlaying.textContent !== title;
    currentlyPlaying.textContent = title;
    currentArtist.textContent = artist || "";
    currentArtist.classList.toggle("hidden", !artist);
    nowPlaying.classList.remove("hidden");
    // Short fade-in when the program changes
    if (changed) {
      nowPlaying.animate(
        [
          { opacity: 0, transform: "translateY(3px)" },
          { opacity: 1, transform: "none" },
        ],
        { duration: 200, easing: "ease-out" },
      );
    }
  }

  function getSelectedStation() {
    const radio = document.querySelector('input[type="radio"]:checked');
    return radio ? radio.value : null;
  }

  // Fetch the on-air program from the livemeta API and display it.
  // Does nothing (no network traffic) while paused or on a station
  // without a source. A transient network error keeps the last value.
  async function fetchNowPlaying() {
    const url = nowPlayingSources[getSelectedStation()];
    if (!url || !isPlaying) {
      setNowPlaying(null, null);
      return;
    }
    const fetchId = ++nowPlayingFetchId;
    try {
      const response = await fetch(url);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { steps } = await response.json();
      // The response is a map of scheduled steps; the on-air one is the
      // step started (and not ended) right now, falling back to the most
      // recently started step (to survive small schedule gaps).
      const now = Math.floor(Date.now() / 1000);
      const all = Object.values(steps || {});
      const current =
        all.find((step) => step.start <= now && now < step.end) ||
        all
          .filter((step) => step.start <= now)
          .sort((a, b) => b.start - a.start)[0];
      if (fetchId !== nowPlayingFetchId) return; // superseded by a newer fetch
      if (!current || !current.title) {
        setNowPlaying(null, null);
      } else {
        // Music gets a two-line display (title + artist); other
        // programs (e.g. France Info) show the title only.
        setNowPlaying(current.title, current.authors || null);
      }
    } catch {
      // Transient error: keep the last known value.
    }
  }

  // Poll the "now playing" metadata every 30 seconds.
  setInterval(fetchNowPlaying, 30000);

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

});
