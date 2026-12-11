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
  const sleepButton = document.getElementById("sleep-button");
  const sleepRemaining = document.getElementById("sleep-remaining");
  const sleepMenu = document.getElementById("sleep-menu");
  const sleepControl = document.querySelector(".sleep-control");
  const sleepOptions = Array.from(document.querySelectorAll(".sleep-option"));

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
  const rfiScheduleUrl = "data/rfi-schedule.json";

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
  // Loaded on demand, only if RFI is playing; cache the response for later
  // metadata refreshes.
  let rfiSchedulePromise = null;
  // Epoch ms at which the sleep timer stops the radio, or null if the
  // timer is not running.
  let sleepDeadline = null;
  // Id of the sleep timer tick interval, or null if none is running.
  let sleepTickId = null;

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

  // Authoritative stop: pause the element, cancel any in-flight play
  // attempt, and cancel the reconnect loop if it is running. Used when
  // the sleep timer runs out and when the button is tapped while
  // reconnecting.
  function stopPlayback() {
    if (reconnectInterval) {
      clearInterval(reconnectInterval);
      reconnectInterval = null;
      msg.classList.add("hidden");
    }
    // Ignore the outcome of a still-buffering play attempt (e.g. a
    // reconnect retry) so it cannot resurrect the playing state.
    playRequestId++;
    playPending = false;
    isPlaying = false;
    if (!audio.paused) {
      audio.pause();
    }
    setNowPlaying(null, null);
    setButtonIcon("play");
  }

  // Play/Pause button event listener.
  // While the reconnect loop is running, a tap acts as a stop,
  // regardless of the current icon: the loop already retries every 2 s,
  // so a "play" request from the button would add nothing — the tap
  // dismisses the reconnect state.
  playPauseButton.addEventListener("click", () => {
    if (reconnectInterval) {
      stopPlayback();
      return;
    }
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
      // Timer ticks are throttled (or the page frozen) in the background:
      // if the deadline passed while hidden, catch up now (this also
      // refreshes a possibly stale countdown label).
      tickSleepTimer();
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

  // Sleep timer: counts down in real time (pausing the radio does not
  // freeze it) and stops the radio at zero, Spotify-style.
  function formatSleepRemaining(ms) {
    const total = Math.max(0, Math.ceil(ms / 1000));
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${m}:${pad(s)}`;
  }

  function renderSleepRemaining() {
    sleepRemaining.textContent = formatSleepRemaining(
      sleepDeadline - Date.now(),
    );
  }

  function setSleepMenuOpen(open) {
    sleepMenu.classList.toggle("hidden", !open);
    sleepButton.setAttribute("aria-expanded", String(open));
  }

  function startSleepTimer(seconds) {
    clearSleepTimer();
    sleepDeadline = Date.now() + seconds * 1000;
    sleepButton.classList.add("active");
    sleepRemaining.classList.remove("hidden");
    renderSleepRemaining();
    // One tick per second. The deadline is absolute, so throttled ticks
    // in the background cannot accumulate drift — the first tick after
    // the deadline stops the radio.
    sleepTickId = setInterval(tickSleepTimer, 1000);
  }

  function clearSleepTimer() {
    if (sleepTickId !== null) {
      clearInterval(sleepTickId);
      sleepTickId = null;
    }
    sleepDeadline = null;
    sleepButton.classList.remove("active");
    sleepRemaining.classList.add("hidden");
  }

  function tickSleepTimer() {
    if (sleepDeadline === null) return;
    if (Date.now() >= sleepDeadline) {
      clearSleepTimer();
      // Time's up: authoritative stop (cancels a reconnect, if any).
      stopPlayback();
      return;
    }
    renderSleepRemaining();
  }

  sleepButton.addEventListener("click", () => {
    setSleepMenuOpen(sleepMenu.classList.contains("hidden"));
  });
  sleepOptions.forEach((option) => {
    option.addEventListener("click", () => {
      // Keep the chosen duration highlighted when the menu reopens.
      sleepOptions.forEach((o) => o.classList.toggle("selected", o === option));
      setSleepMenuOpen(false);
      const seconds = parseInt(option.dataset.seconds, 10);
      if (seconds === 0) {
        clearSleepTimer();
      } else {
        startSleepTimer(seconds);
      }
    });
  });
  // Close the menu on a tap/click outside of it, or with Escape.
  document.addEventListener("click", (event) => {
    if (!sleepMenu.classList.contains("hidden") &&
        !sleepControl.contains(event.target)) {
      setSleepMenuOpen(false);
    }
  });
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      setSleepMenuOpen(false);
    }
  });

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

  async function loadRfiSchedule() {
    if (!rfiSchedulePromise) {
      rfiSchedulePromise = fetch(rfiScheduleUrl)
        .then((response) => {
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          return response.json();
        })
        .catch((error) => {
          // Allow a later metadata poll to retry if the local JSON failed
          // to load (e.g. a transient network error).
          rfiSchedulePromise = null;
          throw error;
        });
    }
    return rfiSchedulePromise;
  }

  function parseScheduleMinute(time) {
    const [hours, minutes] = time.split(":").map(Number);
    return hours * 60 + minutes;
  }

  function getRfiScheduledProgram(schedule) {
    // RadioScope's grid is in Paris time and says to shift it by +1 hour
    // during summer time. Using a fixed UTC+1 clock is equivalent: it
    // follows the printed winter-time grid year-round and handles DST
    // without depending on the listener's own timezone.
    const scheduleTime = new Date(Date.now() + 60 * 60 * 1000);
    const dayKeys = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
    const calendarDay = scheduleTime.getUTCDay();
    const minute = scheduleTime.getUTCHours() * 60 + scheduleTime.getUTCMinutes();

    // The source organizes overnight schedules as part of the preceding
    // radio day (e.g. Saturday's 00:00–05:00 block follows Friday night).
    const scheduleDay = minute < 5 * 60 ? (calendarDay + 6) % 7 : calendarDay;
    const dayKey = dayKeys[scheduleDay];
    const entries =
      dayKey === "sat" || dayKey === "sun"
        ? schedule[dayKey]
        : schedule.weekdays;
    const override = (schedule.dayOverrides?.[dayKey] || []).find(
      (entry) =>
        parseScheduleMinute(entry.start) <= minute &&
        minute < parseScheduleMinute(entry.end),
    );
    const current =
      override ||
      entries?.find(
        (entry) =>
          parseScheduleMinute(entry.start) <= minute &&
          minute < parseScheduleMinute(entry.end),
      );
    return current?.title || null;
  }

  // Fetch live metadata where an API exists, or resolve RFI's current
  // program from the locally loaded schedule. Does no work while paused.
  // A transient API error keeps the last known value.
  async function fetchNowPlaying() {
    const station = getSelectedStation();
    if (!isPlaying) {
      // Invalidate any request that is still in flight after a pause.
      nowPlayingFetchId++;
      setNowPlaying(null, null);
      return;
    }
    const fetchId = ++nowPlayingFetchId;

    if (station === "rfi") {
      try {
        const schedule = await loadRfiSchedule();
        if (
          fetchId !== nowPlayingFetchId ||
          !isPlaying ||
          getSelectedStation() !== station
        ) {
          return;
        }
        setNowPlaying(getRfiScheduledProgram(schedule), null);
      } catch {
        // The schedule is a local asset; if unavailable, do not leave
        // metadata from a previously selected station on screen.
        if (fetchId === nowPlayingFetchId) setNowPlaying(null, null);
      }
      return;
    }

    const url = nowPlayingSources[station];
    if (!url) {
      setNowPlaying(null, null);
      return;
    }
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
      if (
        fetchId !== nowPlayingFetchId ||
        !isPlaying ||
        getSelectedStation() !== station
      ) {
        return; // superseded by a newer fetch, pause, or station switch
      }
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
