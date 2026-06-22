// Centralized State & Operations for Queue Cure '26
const QueueApp = {
  ws: null,
  reconnectDelay: 1000,
  maxReconnectDelay: 16000,
  stateUpdateCallbacks: [],
  state: null,
  voiceEnabled: localStorage.getItem('voice_enabled') === 'true',
  lastCalledToken: null,

  // Toast notification helper
  showToast(message, type = 'info') {
    let container = document.getElementById('toast-container');
    if (!container) {
      container = document.createElement('div');
      container.id = 'toast-container';
      container.className = 'toast-container';
      document.body.appendChild(container);
    }

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;
    
    let icon = 'ℹ️';
    if (type === 'success') icon = '✅';
    if (type === 'error') icon = '❌';

    toast.innerHTML = `<span>${icon}</span> <span>${message}</span>`;
    container.appendChild(toast);

    // Auto-remove after 4 seconds
    setTimeout(() => {
      toast.classList.add('fade-out');
      toast.addEventListener('animationend', () => {
        toast.remove();
      });
    }, 4000);
  },

  // API requests wrapper with loading indication
  async apiRequest(url, method = 'POST', body = null, triggerBtn = null) {
    // Prevent concurrent calls on the same button
    if (triggerBtn) {
      if (triggerBtn.disabled) return null;
      triggerBtn.disabled = true;
      const originalText = triggerBtn.innerHTML;
      triggerBtn.innerHTML = '<span class="loading-spinner">⌛</span> Processing...';
      triggerBtn.dataset.originalText = originalText;
    }

    try {
      const options = {
        method,
        headers: { 'Content-Type': 'application/json' },
      };
      if (body) {
        options.body = JSON.stringify(body);
      }

      const response = await fetch(url, options);
      const data = await response.json();

      if (!response.ok) {
        throw new Error(data.error || 'Server error occurred.');
      }

      return data;
    } catch (err) {
      this.showToast(err.message, 'error');
      console.error('API Error:', err);
      return null;
    } finally {
      if (triggerBtn) {
        triggerBtn.disabled = false;
        triggerBtn.innerHTML = triggerBtn.dataset.originalText;
      }
    }
  },

  // Initialize WebSocket Connection
  initWS() {
    const protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${protocol}//${window.location.host}`;
    
    this.ws = new WebSocket(wsUrl);

    this.ws.onopen = () => {
      console.log('Connected to Queue Cure server via WS.');
      this.reconnectDelay = 1000; // Reset reconnect delay
      this.showToast('Connected to server (Live Updates Active)', 'success');
    };

    this.ws.onmessage = (event) => {
      try {
        const message = JSON.parse(event.data);
        if (message.type === 'STATE_UPDATE') {
          this.state = message.data;
          this.handleStateUpdate();
        }
      } catch (err) {
        console.error('Error parsing WS message:', err);
      }
    };

    this.ws.onclose = () => {
      console.warn('WS Connection lost. Reconnecting...');
      this.showToast('Connection lost. Reconnecting...', 'error');
      
      setTimeout(() => {
        this.reconnectDelay = Math.min(this.reconnectDelay * 2, this.maxReconnectDelay);
        this.initWS();
      }, this.reconnectDelay);
    };

    this.ws.onerror = (err) => {
      console.error('WS Error:', err);
    };
  },

  // Register callback for state updates
  onStateUpdate(callback) {
    this.stateUpdateCallbacks.push(callback);
    // If state is already loaded, invoke immediately
    if (this.state) {
      callback(this.state);
    }
  },

  // Handle updates and trigger callbacks
  handleStateUpdate() {
    // 1. Process Voice announcement if a new patient is being called
    const currentCalling = this.state.queue.find(p => p.status === 'calling');
    if (currentCalling && currentCalling.tokenNumber !== this.lastCalledToken) {
      this.lastCalledToken = currentCalling.tokenNumber;
      this.announceToken(currentCalling.tokenNumber, currentCalling.name);
    } else if (!currentCalling) {
      this.lastCalledToken = null;
    }

    // 2. Trigger all page-specific updates
    this.stateUpdateCallbacks.forEach(cb => cb(this.state));
  },

  // Fetch initial state via HTTP
  async fetchState() {
    try {
      const response = await fetch('/api/state');
      if (response.ok) {
        this.state = await response.json();
        this.handleStateUpdate();
      }
    } catch (err) {
      console.error('Error fetching initial state:', err);
    }
  },

  // Text-To-Speech engine
  announceToken(tokenNumber, patientName) {
    if (!this.voiceEnabled) return;

    // Use Web Speech API
    if ('speechSynthesis' in window) {
      // Cancel any ongoing speech first
      window.speechSynthesis.cancel();

      // Play a clean entry bell sound using AudioContext
      this.playChime().then(() => {
        const text = `Token number ${tokenNumber}, ${patientName}, please proceed to the doctor's room.`;
        const utterance = new SpeechSynthesisUtterance(text);
        
        // Find a clear English voice if possible
        const voices = window.speechSynthesis.getVoices();
        const engVoice = voices.find(v => v.lang.includes('en-IN') || v.lang.includes('en-GB') || v.lang.includes('en-US'));
        if (engVoice) utterance.voice = engVoice;
        
        utterance.rate = 0.95; // Slightly slower for clarity
        utterance.pitch = 1.0;
        
        window.speechSynthesis.speak(utterance);
      });
    }
  },

  // Synth chime sound
  async playChime() {
    return new Promise((resolve) => {
      try {
        const audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        
        // Chime note 1
        const osc1 = audioCtx.createOscillator();
        const gain1 = audioCtx.createGain();
        osc1.type = 'sine';
        osc1.frequency.setValueAtTime(523.25, audioCtx.currentTime); // C5
        gain1.gain.setValueAtTime(0.15, audioCtx.currentTime);
        gain1.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.6);
        osc1.connect(gain1);
        gain1.connect(audioCtx.destination);
        
        // Chime note 2
        const osc2 = audioCtx.createOscillator();
        const gain2 = audioCtx.createGain();
        osc2.type = 'sine';
        osc2.frequency.setValueAtTime(659.25, audioCtx.currentTime + 0.15); // E5
        gain2.gain.setValueAtTime(0.15, audioCtx.currentTime + 0.15);
        gain2.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.75);
        osc2.connect(gain2);
        gain2.connect(audioCtx.destination);

        osc1.start(audioCtx.currentTime);
        osc1.stop(audioCtx.currentTime + 0.6);
        
        osc2.start(audioCtx.currentTime + 0.15);
        osc2.stop(audioCtx.currentTime + 0.75);

        setTimeout(() => {
          audioCtx.close();
          resolve();
        }, 800);
      } catch (err) {
        console.error('AudioContext fail', err);
        resolve(); // resolve anyway so we still speak
      }
    });
  },

  // Calculate personal wait statistics for a token
  calculateWaitMetrics(tokenNumber) {
    if (!this.state || !this.state.queue) return null;
    
    const targetToken = parseInt(tokenNumber, 10);
    const patientIndex = this.state.queue.findIndex(p => p.tokenNumber === targetToken);
    
    if (patientIndex === -1) return { status: 'not_found' };

    const patient = this.state.queue[patientIndex];
    if (patient.status === 'completed') return { status: 'completed' };
    if (patient.status === 'skipped') return { status: 'skipped' };
    if (patient.status === 'calling') return { status: 'calling' };

    // Count how many WAITING patients are in front of this one
    let aheadCount = 0;
    for (let i = 0; i < patientIndex; i++) {
      if (this.state.queue[i].status === 'waiting') {
        aheadCount++;
      }
    }

    const currentServing = this.state.queue.find(p => p.status === 'calling');
    
    // Wait calculation formula:
    // If someone is in the cabin, wait time = (aheadCount + 1) * avg_time
    // If cabin is empty, wait time = aheadCount * avg_time
    const hasActiveServing = !!currentServing;
    const avgTime = this.state.activeAverageTime || this.state.averageConsultationTime;
    const estimatedMinutes = (aheadCount + (hasActiveServing ? 1 : 0)) * avgTime;

    return {
      status: 'waiting',
      ahead: aheadCount,
      estimatedWait: estimatedMinutes,
      name: patient.name
    };
  },

  // Set voice preference toggle
  toggleVoice(enable) {
    this.voiceEnabled = enable;
    localStorage.setItem('voice_enabled', enable);
    this.showToast(`Voice Announcements ${enable ? 'Enabled' : 'Disabled'}`, 'info');
  }
};

// Initialize common systems on load
window.addEventListener('DOMContentLoaded', () => {
  // Try to load speech voices in background
  if ('speechSynthesis' in window) {
    window.speechSynthesis.getVoices();
  }
});
