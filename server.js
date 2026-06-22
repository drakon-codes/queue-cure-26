const express = require('express');
const http = require('http');
const WebSocket = require('ws');
const path = require('path');

const app = express();
const server = http.createServer(app);
const wss = new WebSocket.Server({ server });

// Middleware
app.use(express.json());
app.use(express.static(path.join(__dirname, 'public')));

// In-Memory Database State
let state = {
  queue: [], // Patients array
  tokenCounter: 101, // Next token number to assign
  averageConsultationTime: 10, // Manual average in minutes
  useHistoricalAverage: false, // Toggle to use calculated average
  doctorOnBreak: false, // Pause state
  completedDurations: [], // Actual times in minutes
};

// History stack for Undo operations (stores deep copies of state)
let historyStack = [];
const MAX_HISTORY = 10;

// Helper to clone state for history
function cloneState(s) {
  return {
    queue: JSON.parse(JSON.stringify(s.queue)),
    tokenCounter: s.tokenCounter,
    averageConsultationTime: s.averageConsultationTime,
    useHistoricalAverage: s.useHistoricalAverage,
    doctorOnBreak: s.doctorOnBreak,
    completedDurations: [...s.completedDurations],
  };
}

// Push to history
function saveHistory() {
  historyStack.push(cloneState(state));
  if (historyStack.length > MAX_HISTORY) {
    historyStack.shift();
  }
}

// Calculate active consultation average
function getActiveAverageTime() {
  if (state.useHistoricalAverage && state.completedDurations.length > 0) {
    const sum = state.completedDurations.reduce((a, b) => a + b, 0);
    // Round to 1 decimal place
    return Math.round((sum / state.completedDurations.length) * 10) / 10;
  }
  return state.averageConsultationTime;
}

// WebSocket broadcast helper
function broadcastState() {
  const activeAvg = getActiveAverageTime();
  
  // Format the data payload to send to clients
  const payload = JSON.stringify({
    type: 'STATE_UPDATE',
    data: {
      ...state,
      activeAverageTime: activeAvg,
    }
  });

  wss.clients.forEach((client) => {
    if (client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

// REST HTTP API Endpoints

// Get current state
app.get('/api/state', (req, res) => {
  res.json({
    ...state,
    activeAverageTime: getActiveAverageTime(),
  });
});

// Add patient
app.post('/api/patients', (req, res) => {
  const { name, phone } = req.body;

  if (!name || name.trim() === '') {
    return res.status(400).json({ error: 'Patient name is required.' });
  }

  saveHistory();

  const newPatient = {
    tokenNumber: state.tokenCounter++,
    name: name.trim(),
    phone: phone ? phone.trim() : '',
    status: 'waiting', // waiting | calling | completed | skipped
    addedAt: Date.now(),
    calledAt: null,
    completedAt: null,
  };

  state.queue.push(newPatient);
  broadcastState();

  res.status(201).json(newPatient);
});

// Call Next patient
app.post('/api/call-next', (req, res) => {
  saveHistory();

  // 1. Mark currently calling patient as completed
  const currentCalling = state.queue.find(p => p.status === 'calling');
  if (currentCalling) {
    currentCalling.status = 'completed';
    currentCalling.completedAt = Date.now();
    
    // Calculate consultation duration in minutes
    if (currentCalling.calledAt) {
      const durationMs = currentCalling.completedAt - currentCalling.calledAt;
      const durationMins = durationMs / 60000;
      // Add duration to completed durations list (keep at least 0.5 minutes for realistic calculation)
      state.completedDurations.push(Math.max(0.5, Math.round(durationMins * 10) / 10));
    }
  }

  // 2. Find next waiting patient
  const nextPatient = state.queue.find(p => p.status === 'waiting');
  if (nextPatient) {
    nextPatient.status = 'calling';
    nextPatient.calledAt = Date.now();
  }

  broadcastState();
  res.json({ success: true, queue: state.queue });
});

// Undo last operation
app.post('/api/undo', (req, res) => {
  if (historyStack.length === 0) {
    return res.status(400).json({ error: 'No actions to undo.' });
  }

  state = historyStack.pop();
  broadcastState();
  res.json({ success: true, queue: state.queue });
});

// Skip a patient
app.post('/api/skip/:token', (req, res) => {
  const token = parseInt(req.params.token, 10);
  const patient = state.queue.find(p => p.tokenNumber === token);

  if (!patient) {
    return res.status(404).json({ error: 'Patient not found.' });
  }

  saveHistory();

  // If they were calling, we clear the active serving state
  if (patient.status === 'calling') {
    patient.calledAt = null;
  }

  patient.status = 'skipped';
  broadcastState();
  res.json({ success: true });
});

// Recall a skipped patient (places them back at the end of the wait queue)
app.post('/api/recall/:token', (req, res) => {
  const token = parseInt(req.params.token, 10);
  const patient = state.queue.find(p => p.tokenNumber === token);

  if (!patient) {
    return res.status(404).json({ error: 'Patient not found.' });
  }

  saveHistory();

  // Set status back to waiting.
  // Note: We can either keep their position or put them at the end. Putting them back at waiting
  // keeps their original position in terms of token ordering, but we can process them as normal.
  patient.status = 'waiting';
  patient.calledAt = null;
  patient.completedAt = null;

  broadcastState();
  res.json({ success: true });
});

// Update settings
app.post('/api/settings', (req, res) => {
  const { averageConsultationTime, useHistoricalAverage, doctorOnBreak } = req.body;

  saveHistory();

  if (averageConsultationTime !== undefined) {
    const parsed = parseInt(averageConsultationTime, 10);
    if (!isNaN(parsed) && parsed > 0) {
      state.averageConsultationTime = parsed;
    }
  }

  if (useHistoricalAverage !== undefined) {
    state.useHistoricalAverage = !!useHistoricalAverage;
  }

  if (doctorOnBreak !== undefined) {
    state.doctorOnBreak = !!doctorOnBreak;
  }

  broadcastState();
  res.json({ success: true, state });
});

// Reset the entire queue
app.post('/api/reset', (req, res) => {
  saveHistory();

  state.queue = [];
  state.tokenCounter = 101;
  state.completedDurations = [];
  state.doctorOnBreak = false;
  // Note: We don't reset manual averageConsultationTime to keep it configured.

  broadcastState();
  res.json({ success: true });
});

// WebSocket Connection Handler
wss.on('connection', (ws) => {
  console.log('New WebSocket Client connected.');
  
  // Immediately send current state on connect
  ws.send(JSON.stringify({
    type: 'STATE_UPDATE',
    data: {
      ...state,
      activeAverageTime: getActiveAverageTime(),
    }
  }));

  ws.on('close', () => {
    console.log('WebSocket Client disconnected.');
  });
});

// Start Server
const PORT = process.env.PORT || 3000;
server.listen(PORT, () => {
  console.log(`Queue Cure server is running on http://localhost:${PORT}`);
});
