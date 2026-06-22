# Queue Cure '26 — Architecture & System Design Notes

This document contains the engineering logs, system design diagrams, mathematical derivations, and concurrency strategies behind **Queue Cure '26**. 

---

## 1. System Topology & Data Flow

Below is the event-driven communication flow showing how receptionist actions sync state changes to the waiting room TV board and patient mobile devices in real-time.

```mermaid
sequenceDiagram
    autonumber
    actor R as Receptionist
    actor P as Patient
    participant S as Express Server
    participant W as WebSocket Hub
    participant TV as Waiting Room TV

    R->>S: "POST /api/patients (Name, Phone)"
    Note over S: Save state snapshot to Undo stack
    S->>S: Push patient to Queue array & increment tokenCounter
    S->>W: Trigger Broadcast
    W->>TV: "WS: STATE_UPDATE (New queue payload)"
    W->>R: "WS: STATE_UPDATE (Trigger ticket print slip)"
    W->>P: "WS: STATE_UPDATE (Refresh mobile tracker wait estimation)"
    
    R->>S: "POST /api/call-next"
    Note over S: Calculate actual duration of completed patient
    S->>S: Set active status to 'calling' and record timestamp
    S->>W: Trigger Broadcast
    TV->>TV: "Synthesize Chime & speak aloud token announcement"
```

---

## 2. Wait Time Mathematical Derivation

Rather than using a hardcoded wait time placeholder, Queue Cure dynamically calculates wait times on the server using two methodologies.

### Formula for Waiting Patient at Index $k$ in the queue:
$$\text{Wait Time}_k = (\text{Patients Ahead}_k + \Delta) \times \text{Average Consultation Speed}$$

Where:
* $\text{Patients Ahead}_k$ is the count of active patients ahead of index $k$ whose status is `'waiting'`.
* $\Delta$ is the Cabin Occupancy Modifier:
  $$\Delta = \begin{cases} 
  1 & \text{if a patient is currently active in the doctor's cabin (status: 'calling')} \\
  0 & \text{if the doctor's cabin is empty}
  \end{cases}$$
* $\text{Average Consultation Speed}$ is calculated using one of two modes selected by the receptionist:
  1. **Manual Mode:** A user-configured sliding value (default $10$ minutes).
  2. **Historical Mode:** A dynamic running average calculated from completed consultations:
     $$\text{Historical Average} = \frac{1}{N} \sum_{i=1}^{N} (\text{completedAt}_i - \text{calledAt}_i)$$
     *(where $N$ is the total number of patients completed during the day).*

---

## 3. Concurrency & Race Condition Safeguards

In high-traffic clinics, multiple check-in tabs might hit the server simultaneously. The system implements the following backend protections:

1. **In-Memory Thread-Safe State:** 
   State is stored in a single memory namespace on the Node.js server. Node's single-threaded event loop processes requests sequentially, guaranteeing that array mutations and variable updates cannot overlap or corrupt state.
2. **Atomic Token Generation:**
   Instead of querying an external database or counting queue length (which can lead to duplicate IDs if two requests execute concurrently), the server uses a strictly incrementing, isolated integer counter (`tokenCounter++`) for token assignment.
3. **Interactive UI Throttling:**
   To prevent double-calls on buttons (e.g. a receptionist double-clicking "Call Next" during a network lag spike), the client immediately disables action buttons and shows a spinner. The buttons remain disabled until the server sends the updated state.

---

## 4. Edge Cases & Exception Triage

| Edge Case | Risk | Mitigation Strategy |
| :--- | :--- | :--- |
| **Accidental "Call Next" Click** | Disrupts clinic order, skips patient prematurely. | **Undo Action Stack:** The server maintains a history stack of the last 10 states. Clicking "Undo" pops the last state snapshot, restoring the previous caller, queue order, and timestamps instantly. |
| **Patient Absent When Called** | Queue stalls, wait estimates for other patients become inaccurate. | **Skip & Recall State:** Bypassing a patient changes their status to `'skipped'`. This instantly recalculates wait times for downstream patients. A separate "Recall" action is available to restore them to the active queue when they return. |
| **Doctor Takes a Break** | Wait estimations become invalid while patients are waiting. | **Break Mode Toggle:** Freezes estimations and overlays a prominent "Doctor on Break" screen on the Waiting Room display to keep patients informed. |
| **Network Disconnection** | Waiting room TV halts updates and desyncs. | **Exponential Backoff Reconnect:** The WebSocket client automatically attempts reconnection. Upon re-establishing a connection, it fetches the latest server state immediately to sync the UI. |
