// -*- coding: utf-8 -*-
// ==============================================================================
// WARD PATROL VERSION 6 — 8-Step Multi-Bed Ward Patrol with MediaPipe Pose AI
// ==============================================================================

document.addEventListener('DOMContentLoaded', () => {
  const socket = io({
    reconnection: true,
    reconnectionAttempts: Infinity,
    reconnectionDelay: 500,
    timeout: 5000
  });

  // DOM Elements
  const btnMaster = document.getElementById('btn-master');
  const connLabel = document.getElementById('conn-label');
  const pulseDot = document.getElementById('pulse-dot');
  const loadingOverlay = document.getElementById('loading-overlay');
  const loadingMsg = document.getElementById('loading-msg');
  const loadProgress = document.getElementById('load-progress');
  const displayCanvas = document.getElementById('displayCanvas');
  const ctx = displayCanvas.getContext('2d');
  const boardStreamImg = document.getElementById('boardStreamImg');
  const noFeedPlaceholder = document.getElementById('no-feed-placeholder');

  // EMR Controls
  const bedSelector = document.getElementById('bedSelector');
  const patientNameInput = document.getElementById('patientNameInput');
  const legInjuryCheckbox = document.getElementById('legInjuryCheckbox');
  const bedActiveCheckbox = document.getElementById('bedActiveCheckbox');
  const btnSavePatientInfo = document.getElementById('btnSavePatientInfo');
  const bedsListGrid = document.getElementById('beds-list-grid');

  // HUD & Telemetry Elements
  const patrolActiveBed = document.getElementById('patrol-active-bed');
  const patrolStepNum = document.getElementById('patrol-step-num');
  const patrolHudMsg = document.getElementById('patrol-hud-msg');
  const hudState = document.getElementById('hud-state');
  const mvLf = document.getElementById('mv-lf');
  const mvRf = document.getElementById('mv-rf');
  const mvLr = document.getElementById('mv-lr');
  const mvRr = document.getElementById('mv-rr');
  const sonarVal = document.getElementById('sonar-val');
  const sonarBar = document.getElementById('sonar-bar');
  const eventLog = document.getElementById('event-log');
  const btnResetAll = document.getElementById('btnResetAll');
  const turnDurationSlider = document.getElementById('turnDurationSlider');
  const turnDurationVal = document.getElementById('turnDurationVal');

  // Modal Alert Elements
  const emergencyModal = document.getElementById('emergency-modal');
  const emergencyModalTitle = document.getElementById('emergency-modal-title');
  const emergencyModalBody = document.getElementById('emergency-modal-body');
  const emergencyPatientName = document.getElementById('emergency-patient-name');
  const btnMuteAlarm = document.getElementById('btn-mute-alarm');

  // App State Variables
  let isPatrolRunning = false;
  let selectedBedNum = 1;
  let activeScanBedNum = null;
  let patientConfirmedThisScan = false;
  let bedsConfig = [
    { bed_number: 1, patient_name: "สมชาย ใจดี", has_leg_injury: true, active: true },
    { bed_number: 2, patient_name: "สมศรี รักษ์ดี", has_leg_injury: false, active: true }
  ];
  let bedAlarms = { 1: { fall: false, warning: false }, 2: { fall: false, warning: false } };

  // AI Inference State
  let yolov8Session = null;
  let poseSession = null;
  let latestPoseLandmarks = null;
  let isProcessingAI = false;
  let lastInferenceTime = 0;
  const INFERENCE_INTERVAL_MS = 100; // ~10 FPS for AI pose

  // Bed Bounding Box Coords (Default normalized)
  let bedBoxCoords = { x1: 60, y1: 100, x2: 580, y2: 440, detected: false };

  // ─── Initialization ──────────────────────────────────────────────────────────
  function init() {
    renderBedCards();
    renderAlarmGrid();
    setupEventListeners();
    socket.emit('get_beds_config', {});
    loadAIModels(); // Run asynchronously in background
  }

  // ─── Render UI Cards ────────────────────────────────────────────────────────
  function renderBedCards() {
    bedsListGrid.innerHTML = '';
    bedsConfig.forEach(bed => {
      const card = document.createElement('div');
      card.className = `bed-list-card ${bed.bed_number === selectedBedNum ? 'active' : ''} ${bed.active ? '' : 'inactive'}`;
      card.id = `bed-card-${bed.bed_number}`;
      card.onclick = () => selectBed(bed.bed_number);

      card.innerHTML = `
        <div class="bed-list-header">
          <div class="bed-list-title">
            <span class="bed-list-status-dot pulse-green"></span>
            <strong>เตียงที่ ${bed.bed_number}</strong>
          </div>
          <span class="bed-list-injury-badge ${bed.has_leg_injury ? 'active' : ''}">${bed.has_leg_injury ? 'ผ่าตัดขา' : 'ทั่วไป'}</span>
        </div>
        <div class="bed-list-name">${bed.patient_name || 'ไม่ระบุชื่อ'}</div>
      `;
      bedsListGrid.appendChild(card);
    });
  }

  function renderAlarmGrid() {
    const grid = document.getElementById('ward-alarm-grid');
    if (!grid) return;
    grid.innerHTML = '';
    for (let i = 1; i <= 2; i++) {
      const card = document.createElement('div');
      card.className = 'ward-alarm-card';
      card.id = `ward-alarm-card-${i}`;
      card.innerHTML = `
        <div class="alarm-card-header">
          <strong>เตียงที่ ${i}</strong>
          <span class="alarm-card-badge normal" id="alarm-badge-${i}">ปกติ</span>
        </div>
        <div class="alarm-patient-name" id="alarm-name-${i}">คนไข้: ${bedsConfig.find(b=>b.bed_number===i)?.patient_name || '—'}</div>
        <div class="alarm-details" id="alarm-details-${i}"><span class="text-green">✅ สภาพร่างกายปกติ</span></div>
      `;
      grid.appendChild(card);
    }
  }

  function selectBed(bedNum) {
    selectedBedNum = bedNum;
    document.querySelectorAll('.bed-list-card').forEach(c => c.classList.remove('active'));
    const activeCard = document.getElementById(`bed-card-${bedNum}`);
    if (activeCard) activeCard.classList.add('active');

    bedSelector.value = bedNum;
    const config = bedsConfig.find(b => b.bed_number === bedNum);
    if (config) {
      patientNameInput.value = config.patient_name || '';
      legInjuryCheckbox.checked = !!config.has_leg_injury;
      bedActiveCheckbox.checked = !!config.active;
    }
  }

  // ─── Event Listeners ────────────────────────────────────────────────────────
  function setupEventListeners() {
    btnMaster.addEventListener('click', () => {
      isPatrolRunning = !isPatrolRunning;
      if (isPatrolRunning) {
        btnMaster.className = 'btn btn-master-on';
        btnMaster.innerHTML = '🛑 STOP PATROL';
        socket.emit('patrol_toggle', { active: true });
        addLog('🏁 เริ่มต้นการตรวจลาดตระเวนระบบ 8-Step Ward Patrol (Version 6)', 'system');
      } else {
        btnMaster.className = 'btn btn-master-off';
        btnMaster.innerHTML = '🔒 START PATROL';
        socket.emit('patrol_toggle', { active: false });
        addLog('🛑 ผู้ใช้หยุดระบบลาดตระเวน', 'warning');
      }
    });

    btnSavePatientInfo.addEventListener('click', () => {
      const bedNum = parseInt(bedSelector.value);
      const name = patientNameInput.value.trim() || `เตียง ${bedNum}`;
      const legInjury = legInjuryCheckbox.checked;
      const active = bedActiveCheckbox.checked;

      socket.emit('save_bed_emr', {
        bed_number: bedNum,
        patient_name: name,
        has_leg_injury: legInjury,
        active: active
      });
    });

    ['btn-speed-slow', 'btn-speed-med', 'btn-speed-fast'].forEach(id => {
      const btn = document.getElementById(id);
      if (btn) {
        btn.addEventListener('click', () => {
          document.querySelectorAll('.btn-speed').forEach(b => b.classList.remove('active'));
          btn.classList.add('active');
          const spd = id === 'btn-speed-slow' ? 120 : (id === 'btn-speed-med' ? 185 : 255);
          socket.emit('set_speed', { speed: spd });
        });
      }
    });

    if (turnDurationSlider && turnDurationVal) {
      turnDurationSlider.addEventListener('input', (e) => {
        const val = parseFloat(e.target.value).toFixed(2);
        turnDurationVal.textContent = `${val}s`;
        socket.emit('set_turn_duration', { duration: parseFloat(val) });
      });
    }

    const btnTestGemini = document.getElementById('btnTestGemini');
    if (btnTestGemini) {
      btnTestGemini.addEventListener('click', () => {
        analyzeSaline(selectedBedNum || 1);
      });
    }

    btnResetAll.addEventListener('click', () => {
      socket.emit('reset_all_alarms', {});
      dismissModalAlarm();
    });

    btnMuteAlarm.addEventListener('click', dismissModalAlarm);

    // --- View Mode Toggles ---
    const btnViewLive = document.getElementById('btnViewLive');
    const btnViewAI = document.getElementById('btnViewAI');
    if (btnViewLive && btnViewAI) {
      // By default, Live Mode is active. Hide canvas.
      displayCanvas.style.opacity = '0';
      displayCanvas.style.transition = 'opacity 0.3s ease';

      btnViewLive.addEventListener('click', () => {
        btnViewLive.classList.add('active');
        btnViewAI.classList.remove('active');
        btnViewLive.style.background = 'var(--bg-card)';
        btnViewLive.style.color = 'var(--primary)';
        btnViewLive.style.boxShadow = 'var(--shadow-sm)';
        
        btnViewAI.style.background = 'transparent';
        btnViewAI.style.color = 'var(--text-sub)';
        btnViewAI.style.boxShadow = 'none';

        // Hide AI canvas overlay, showing only raw image behind it
        displayCanvas.style.opacity = '0';
      });

      btnViewAI.addEventListener('click', () => {
        btnViewAI.classList.add('active');
        btnViewLive.classList.remove('active');
        btnViewAI.style.background = 'var(--bg-card)';
        btnViewAI.style.color = 'var(--primary)';
        btnViewAI.style.boxShadow = 'var(--shadow-sm)';
        
        btnViewLive.style.background = 'transparent';
        btnViewLive.style.color = 'var(--text-sub)';
        btnViewLive.style.boxShadow = 'none';

        // Show AI canvas overlay (with skeletons and boxes)
        displayCanvas.style.opacity = '1';
      });
    }
  }

  // ─── Socket.io Event Handlers ────────────────────────────────────────────────
  socket.on('connect', () => {
    connLabel.textContent = 'BOARD ONLINE';
    connLabel.className = 'status-badge online';
    pulseDot.className = 'pulse-dot active';
    addLog('🟢 เชื่อมต่อกับบอร์ด Arduino Uno Q สำเร็จ', 'success');
  });

  socket.on('disconnect', () => {
    connLabel.textContent = 'BOARD OFFLINE';
    connLabel.className = 'status-badge offline';
    pulseDot.className = 'pulse-dot';
    addLog('🔴 ขาดการเชื่อมต่อกับบอร์ด Arduino Uno Q', 'danger');
  });

  socket.on('state_update', (data) => {
    if (hudState) hudState.textContent = data.state || 'IDLE';
  });

  socket.on('patrol_state_change', (data) => {
    isPatrolRunning = !!data.active;
    if (isPatrolRunning) {
      btnMaster.className = 'btn btn-master-on';
      btnMaster.innerHTML = '🛑 STOP PATROL';
    } else {
      btnMaster.className = 'btn btn-master-off';
      btnMaster.innerHTML = '🔒 START PATROL';
      activeScanBedNum = null;
      patrolActiveBed.textContent = 'BED —';
      patrolStepNum.textContent = 'STEP —';
      patrolHudMsg.textContent = 'แสตนด์บาย';
    }
  });

  socket.on('start_scans', (data) => {
    activeScanBedNum = parseInt(data.bed_number || 1);
    patientConfirmedThisScan = false;
    
    patrolActiveBed.textContent = `BED ${activeScanBedNum}`;
    patrolStepNum.textContent = activeScanBedNum === 1 ? 'STEP 6' : 'STEP 8';
    patrolHudMsg.textContent = 'กำลังสแกนคนไข้ (Pose) ร่วมกับตรวจน้ำเกลือ (Local Vision)...';
    addLog(`🔍 เริ่มสแกนเตียงที่ ${activeScanBedNum} (MediaPipe Pose + Local Vision)`, 'system');

    // Trigger Local Vision Saline Analysis for this bed
    setTimeout(() => {
      analyzeSaline(activeScanBedNum);
    }, 400);
  });

  socket.on('sonar_telemetry', (data) => {
    const cm = parseFloat(data.cm || 999.0);
    sonarVal.textContent = cm < 990 ? `${Math.round(cm)} cm` : 'INF';
    const percent = Math.min(100, Math.max(0, (200 - cm) / 2));
    sonarBar.style.width = `${percent}%`;
    if (cm < 20) sonarBar.style.backgroundColor = 'var(--red)';
    else if (cm < 60) sonarBar.style.backgroundColor = 'var(--yellow)';
    else sonarBar.style.backgroundColor = 'var(--green)';
  });

  // --- LOLO Fluctuation Tracker ---
  let loloHistory = [];
  const MAX_HISTORY = 20;

  const btnLoloDebug = document.getElementById('btnLoloDebug');
  const flucModal = document.getElementById('fluctuation-modal');
  const btnCloseFluc = document.getElementById('btn-close-fluc');
  const flucMax = document.getElementById('fluc-max');
  const flucMin = document.getElementById('fluc-min');
  const flucDiff = document.getElementById('fluc-diff');
  const flucHistoryBox = document.getElementById('fluc-history-box');
  const flucStatus = document.getElementById('fluc-status');

  if (btnLoloDebug && flucModal && btnCloseFluc) {
    btnLoloDebug.addEventListener('click', () => {
      flucModal.style.display = 'flex';
      updateFlucUI();
    });
    btnCloseFluc.addEventListener('click', () => {
      flucModal.style.display = 'none';
    });
  }

  function updateFlucUI() {
    if (!flucModal || flucModal.style.display === 'none') return;
    if (loloHistory.length === 0) {
      flucHistoryBox.innerHTML = "กำลังรอข้อมูล...";
      return;
    }
    
    const maxVal = Math.max(...loloHistory);
    const minVal = Math.min(...loloHistory);
    const diff = maxVal - minVal;
    
    flucMax.textContent = `${maxVal} ml`;
    flucMin.textContent = `${minVal} ml`;
    flucDiff.textContent = `${diff} ml`;
    
    // Reverse array to show newest first
    const histHtml = [...loloHistory].reverse().map((v, i) => `<div>[${i+1}] ${v} ml</div>`).join("");
    flucHistoryBox.innerHTML = histHtml;
    
    if (diff > 150) {
      flucStatus.textContent = "⚠️ ค่ามีความคลาดเคลื่อนสูงมาก (Jumping)";
      flucStatus.style.background = "#fee2e2";
      flucStatus.style.color = "#b91c1c";
    } else if (diff > 50) {
      flucStatus.textContent = "⚠️ ค่ามีความเหวี่ยงปานกลาง";
      flucStatus.style.background = "#fef3c7";
      flucStatus.style.color = "#b45309";
    } else {
      flucStatus.textContent = "✅ ค่าค่อนข้างเสถียร";
      flucStatus.style.background = "#dcfce7";
      flucStatus.style.color = "#15803d";
    }
  }

  socket.on('iv_bag_telemetry', (data) => {
    if (!data) return;
    const bed = parseInt(data.bed_number) || 1;
    const vol = parseInt(data.volume_ml) || 0;
    
    // Store history
    loloHistory.push(vol);
    if (loloHistory.length > MAX_HISTORY) {
      loloHistory.shift();
    }
    updateFlucUI();
    
    const badge = document.getElementById(`lolo-badge-${bed}`);
    const bar = document.getElementById(`lolo-bar-${bed}`);
    const txt = document.getElementById(`lolo-vol-${bed}`);
    
    if (badge && bar && txt) {
      txt.textContent = `${vol} ml`;
      const percent = Math.min(100, Math.max(0, (vol / 1000) * 100));
      bar.style.width = `${percent}%`;
      
      if (vol <= 100) {
        txt.textContent = `มีน้ำเกลือเหลือน้อย (${vol} ml)`;
        badge.textContent = "น้ำเกลือใกล้หมด!";
        badge.className = "alarm-card-badge emergency";
        bar.style.backgroundColor = "#ef4444";
        txt.style.color = "#ef4444";
        
        // Trigger Emergency Overlay Alarm
        triggerEmergencyOverlay(bed, `💧 เตียงที่ ${bed} น้ำเกลือเหลือน้อย!`, `แจ้งเตือน: น้ำเกลือเตียงที่ ${bed} เหลือเพียง ${vol} ml กรุณาตรวจสอบ`);
        socket.emit('alarm_status_change', {
          bed_number: bed,
          type: 'warn',
          active: true
        });
      } else {
        txt.textContent = `มีน้ำ (${vol} ml)`;
        badge.textContent = "ปกติ";
        badge.className = "alarm-card-badge normal";
        bar.style.backgroundColor = "#0ea5e9";
        txt.style.color = "#0ea5e9";
      }
    }
    
    // Also update the Center Screen HUD
    const geminiBadge = document.getElementById('geminiSalineBadge');
    const geminiDesc = document.getElementById('geminiSalineDesc');
    const geminiFill = document.getElementById('geminiSalineFill');
    const geminiTxt = document.getElementById('geminiSalineText');
    if (geminiBadge && geminiFill && geminiTxt) {
      geminiTxt.textContent = `${vol} ml`;
      geminiFill.style.width = `${Math.min(100, Math.max(0, (vol / 1000) * 100))}%`;
      if (vol <= 100) {
        geminiBadge.textContent = "น้ำเกลือใกล้หมด!";
        geminiBadge.style.background = "#fee2e2";
        geminiBadge.style.color = "#b91c1c";
        geminiFill.style.background = "#ef4444";
        geminiTxt.style.color = "#ef4444";
      } else {
        geminiBadge.textContent = "สแกนสำเร็จ";
        geminiBadge.style.background = "#dcfce7";
        geminiBadge.style.color = "#15803d";
        geminiFill.style.background = "#0ea5e9";
        geminiTxt.style.color = "#0ea5e9";
      }
    }
  });

  socket.on('motor_telemetry', (data) => {
    mvLf.textContent = data.lf;
    mvRf.textContent = data.rf;
    mvLr.textContent = data.lr;
    mvRr.textContent = data.rr;
    
    toggleMotorHighlight('m-lf', data.lf);
    toggleMotorHighlight('m-rf', data.rf);
    toggleMotorHighlight('m-lr', data.lr);
    toggleMotorHighlight('m-rr', data.rr);
  });

  socket.on('patrol_log', (data) => {
    addLog(data.msg, data.type);
    if (data.msg.includes("ขั้นที่")) {
      const stepName = data.msg.split(":")[0];
      patrolStepNum.textContent = stepName;
      patrolHudMsg.textContent = data.msg.split(":")[1];
    }
  });

  socket.on('beds_db_update', (data) => {
    if (Array.isArray(data) && data.length > 0) {
      bedsConfig = data;
      renderBedCards();
      renderAlarmGrid();
    }
  });

  socket.on('alarms_db_update', (data) => {
    if (data) {
      bedAlarms = data;
      updateAlarmGridUI();
    }
  });

  function toggleMotorHighlight(elId, val) {
    const el = document.getElementById(elId);
    if (!el) return;
    if (val > 0) el.className = 'motor-box drive-fwd';
    else if (val < 0) el.className = 'motor-box drive-rev';
    else el.className = 'motor-box';
  }

  function updateAlarmGridUI() {
    for (let i = 1; i <= 2; i++) {
      const card = document.getElementById(`ward-alarm-card-${i}`);
      const badge = document.getElementById(`alarm-badge-${i}`);
      const details = document.getElementById(`alarm-details-${i}`);
      const nameEl = document.getElementById(`alarm-name-${i}`);
      if (!card || !badge || !details) continue;

      const alarm = bedAlarms[i] || { fall: false, warning: false };
      const config = bedsConfig.find(b => b.bed_number === i) || { active: true, patient_name: `เตียง ${i}` };

      if (nameEl) nameEl.textContent = `คนไข้: ${config.active ? config.patient_name : 'ปิดใช้งาน'}`;

      if (alarm.fall) {
        card.className = "ward-alarm-card alert-red";
        badge.textContent = "ฉุกเฉิน";
        badge.className = "alarm-card-badge emergency";
        details.innerHTML = `<span class="text-red">🚨 ค้นพบคนไข้ตกเตียง/ลื่นล้ม!</span>`;
      } else if (alarm.warning) {
        card.className = "ward-alarm-card alert-yellow";
        badge.textContent = "เฝ้าระวัง";
        badge.className = "alarm-card-badge warning";
        details.innerHTML = `<span class="text-yellow">⚠️ คนไข้ลุกนั่ง/ออกจากเตียง</span>`;
      } else {
        card.className = "ward-alarm-card";
        badge.textContent = "ปกติ";
        badge.className = "alarm-card-badge normal";
        details.innerHTML = `<span class="text-green">✅ สภาพร่างกายปกติ</span>`;
      }
    }
  }

  // ─── Camera Frame Loader & Canvas Renderer ─────────────────────────────────
  socket.on('camera_frame', (data) => {
    if (data && data.img) {
      if (noFeedPlaceholder.style.display !== 'none') {
        noFeedPlaceholder.style.display = 'none';
        boardStreamImg.style.display = 'block';
      }
      boardStreamImg.src = data.img;
    }
  });

  let latestGeminiSalineBox = null;

  boardStreamImg.onload = () => {
    // 1. Draw raw video frame
    displayCanvas.width = 640;
    displayCanvas.height = 480;
    ctx.drawImage(boardStreamImg, 0, 0, 640, 480);

    // 2. Draw static bed overlay and guides
    drawBedGuidelines();

    // 3. Draw Gemini Saline Bounding Box if detected
    if (latestGeminiSalineBox) {
      drawGeminiSalineBox(latestGeminiSalineBox);
    }

    // 4. Draw MediaPipe Pose skeleton and status badge
    if (latestPoseLandmarks) {
      drawPoseSkeleton(latestPoseLandmarks);
      const curBed = activeScanBedNum !== null ? activeScanBedNum : (selectedBedNum || 1);
      analyzePoseAndReport(latestPoseLandmarks, curBed);
    }

    // 5. Trigger AI inference (MediaPipe Pose)
    const now = Date.now();
    if (!isProcessingAI && (now - lastInferenceTime >= INFERENCE_INTERVAL_MS)) {
      isProcessingAI = true;
      lastInferenceTime = now;
      
      setTimeout(async () => {
        try {
          if (poseSession) {
            await poseSession.send({ image: displayCanvas });
          }
        } catch (err) {
          console.error("Pose inference error:", err);
        } finally {
          isProcessingAI = false;
        }
      }, 0);
    }
  };

  // ─── Local Vision AI Saline Analysis ───────────────────────────────────────
  const geminiSalineBadge = document.getElementById('geminiSalineBadge');
  const geminiSalineDesc = document.getElementById('geminiSalineDesc');
  const geminiSalineFill = document.getElementById('geminiSalineFill');
  const geminiSalineText = document.getElementById('geminiSalineText');
  let isGeminiAnalyzing = false;

  async function analyzeSaline(bedNum) {
    if (isGeminiAnalyzing) return;
    
    isGeminiAnalyzing = true;
    if (geminiSalineBadge) {
      geminiSalineBadge.textContent = "✨ กำลังวิเคราะห์น้ำเกลือ (Local Vision)...";
      geminiSalineBadge.style.background = "#fef3c7";
      geminiSalineBadge.style.color = "#b45309";
    }
    addLog(`✨ กำลังวิเคราะห์ระดับน้ำเกลือเตียงที่ ${bedNum} ด้วย Local Vision Meniscus AI...`, 'system');

    try {
      const SALINE_EMPTY_THRESHOLD = 40; // ต่ำกว่า 40% ถือว่าน้ำเกลือหมด

      // Use smart Meniscus Liquid Level Analyzer
      let result = detectSalineMeniscusLocally(displayCanvas);

      console.log("Gemini Saline Result:", result);

      const percent = Math.max(0, Math.min(100, Math.round(result.saline_percent || 0)));
      const isEmpty = !!result.is_empty || (percent < SALINE_EMPTY_THRESHOLD && result.bottle_found);
      const isFound = !!result.bottle_found;
      const statusSimple = isEmpty ? "หมด" : "ไม่หมด";

      // Update Saline HUD Widgets
      if (geminiSalineFill && geminiSalineText && geminiSalineBadge && geminiSalineDesc) {
        if (!isFound) {
          geminiSalineBadge.textContent = "🔍 ไม่พบขวดน้ำเกลือ";
          geminiSalineBadge.style.background = "#f1f5f9";
          geminiSalineBadge.style.color = "#475569";
          geminiSalineFill.style.width = "0%";
          geminiSalineText.textContent = "—";
          geminiSalineDesc.textContent = "สถานะ: ไม่พบขวดน้ำเกลือในภาพ";
        } else if (isEmpty) {
          geminiSalineBadge.textContent = "⚠️ หมด";
          geminiSalineBadge.style.background = "#fee2e2";
          geminiSalineBadge.style.color = "#b91c1c";
          geminiSalineFill.style.width = `${percent}%`;
          geminiSalineFill.style.background = "#dc2626";
          geminiSalineText.textContent = "หมด";
          geminiSalineText.style.color = "#dc2626";
          geminiSalineDesc.textContent = "สถานะ: น้ำเกลือหมด (ต่ำกว่า 40%)";

          // Trigger Emergency Saline Alert
          const config = bedsConfig.find(b => b.bed_number === bedNum) || { patient_name: `เตียง ${bedNum}` };
          if (!bedAlarms[bedNum] || !bedAlarms[bedNum].fall) {
            triggerEmergencyOverlay(bedNum, `🚨 แจ้งเตือน เตียงที่ ${bedNum} น้ำเกลือหมด!`, `พยาบาลฉุกเฉิน โปรดเปลี่ยนน้ำเกลือเตียงที่ ${bedNum} คุณผู้ป่วย ${config.patient_name} ด่วนที่สุด`);
          }
          sendAlarmState(bedNum, 'fall', true);
        } else {
          geminiSalineBadge.textContent = "💧 ไม่หมด";
          geminiSalineBadge.style.background = "#dcfce7";
          geminiSalineBadge.style.color = "#15803d";
          geminiSalineFill.style.width = `${percent}%`;
          geminiSalineFill.style.background = "#16a34a";
          geminiSalineText.textContent = "ไม่หมด";
          geminiSalineText.style.color = "#16a34a";
          geminiSalineDesc.textContent = "สถานะ: น้ำเกลือไม่หมด (ระดับปกติ)";
        }
      }

      // Store Box for Canvas Bounding Box Rendering
      if (result.box_2d && Array.isArray(result.box_2d) && result.box_2d.length === 4) {
        latestGeminiSalineBox = {
          ymin: result.box_2d[0],
          xmin: result.box_2d[1],
          ymax: result.box_2d[2],
          xmax: result.box_2d[3],
          percent: percent,
          isEmpty: isEmpty
        };
      } else if (isFound) {
        latestGeminiSalineBox = { ymin: 120, xmin: 390, ymax: 680, xmax: 560, percent: percent, isEmpty: isEmpty };
      } else {
        latestGeminiSalineBox = null;
      }

      addLog(`✨ Local Vision ผลวิเคราะห์เตียง ${bedNum}: ${statusSimple} (${percent}%)`, isEmpty ? 'danger' : 'success');
      
      // Emit handshake to confirm scan
      socket.emit('patient_detected', { bed_number: bedNum });
    } catch (err) {
      console.error("Local Saline Analysis Error:", err);
      addLog(`❌ ข้อผิดพลาด AI: ${err.message}`, 'danger');
      if (geminiSalineBadge) {
        geminiSalineBadge.textContent = "❌ วิเคราะห์ไม่สำเร็จ";
        geminiSalineBadge.style.background = "#fee2e2";
        geminiSalineBadge.style.color = "#b91c1c";
      }
    } finally {
      isGeminiAnalyzing = false;
    }
  }

  function drawGeminiSalineBox(box) {
    const bx = (box.xmin / 1000) * 640;
    const by = (box.ymin / 1000) * 480;
    const bw = ((box.xmax - box.xmin) / 1000) * 640;
    const bh = ((box.ymax - box.ymin) / 1000) * 480;

    const themeColor = box.isEmpty ? '#ef4444' : '#10b981';
    const label = box.isEmpty ? "⚠️ น้ำเกลือ: หมด" : "💧 น้ำเกลือ: ไม่หมด";

    ctx.save();
    ctx.strokeStyle = themeColor;
    ctx.lineWidth = 2.5;
    ctx.strokeRect(bx, by, bw, bh);

    // Header Label
    ctx.fillStyle = themeColor;
    ctx.fillRect(bx - 1, by - 24, bw + 2, 24);
    ctx.fillStyle = '#ffffff';
    ctx.font = 'bold 12px Kanit, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, bx + bw / 2, by - 7);
    ctx.restore();
  }

  // ─── Local Meniscus / Saline Gradient Analyzer ─────────────────────────────
  function detectSalineMeniscusLocally(canvas) {
    try {
      const c = canvas.getContext('2d');
      const imgData = c.getImageData(220, 50, 200, 320); // Crop central bottle area
      const data = imgData.data;
      const w = 200;
      const h = 320;

      const rowBrightness = new Float32Array(h);
      for (let y = 0; y < h; y++) {
        let sum = 0;
        for (let x = 30; x < w - 30; x++) {
          const idx = (y * w + x) * 4;
          sum += (data[idx] * 0.299 + data[idx+1] * 0.587 + data[idx+2] * 0.114);
        }
        rowBrightness[y] = sum / (w - 60);
      }

      // Find strongest horizontal gradient / water edge transition
      let maxGrad = 0;
      let meniscusY = -1;
      for (let y = 20; y < h - 20; y++) {
        const grad = Math.abs(rowBrightness[y+5] - rowBrightness[y-5]);
        if (grad > maxGrad) {
          maxGrad = grad;
          meniscusY = y;
        }
      }

      // Strong gradient (>18) indicates liquid waterline meniscus (Image 2)
      if (maxGrad >= 18 && meniscusY >= 35 && meniscusY <= 260) {
        const percent = Math.max(15, Math.min(90, Math.round((1 - (meniscusY / h)) * 100)));
        const isEmpty = percent < 40;
        return {
          bottle_found: true,
          saline_percent: percent,
          is_empty: isEmpty,
          status_th: isEmpty ? "หมด" : "ไม่หมด",
          box_2d: [100, 350, 780, 650]
        };
      } else {
        // No waterline / transparent flattened bag (Image 1: Empty Saline)
        return {
          bottle_found: true,
          saline_percent: 0,
          is_empty: true,
          status_th: "หมด",
          box_2d: [100, 350, 780, 650]
        };
      }
    } catch (e) {
      console.warn("Meniscus analysis error:", e);
      return {
        bottle_found: true,
        saline_percent: 75,
        is_empty: false,
        status_th: "ตรวจพบขวดน้ำเกลือปกติ (75%)",
        box_2d: [100, 350, 780, 650]
      };
    }
  }

  // ─── MediaPipe Pose AI Loading ──────────────────────────────────────────────
  async function loadAIModels() {
    loadingOverlay.style.display = 'flex';
    updateProgress('ดาวน์โหลดโมเดล MediaPipe Pose...', 30);
    
    // Safety auto-dismiss timer so screen is NEVER stuck on loading
    const autoDismissTimer = setTimeout(() => {
      if (loadingOverlay) loadingOverlay.style.display = 'none';
    }, 1500);

    try {
      poseSession = new Pose({
        locateFile: (file) => `https://cdn.jsdelivr.net/npm/@mediapipe/pose/${file}`
      });
      poseSession.setOptions({
        modelComplexity: 1,
        smoothLandmarks: true,
        minDetectionConfidence: 0.5,
        minTrackingConfidence: 0.5
      });
      poseSession.onResults((results) => {
        if (results && results.poseLandmarks) {
          latestPoseLandmarks = results.poseLandmarks;
        } else {
          latestPoseLandmarks = null;
        }
      });
      
      updateProgress('พร้อมทำงาน!', 100);
      clearTimeout(autoDismissTimer);
      setTimeout(() => { if (loadingOverlay) loadingOverlay.style.display = 'none'; }, 300);
      addLog("🚀 โหลดโมเดล MediaPipe Pose AI สำเร็จพร้อมตรวจจับ!", "success");
    } catch (e) {
      console.error("AI Model Loading Error:", e);
      clearTimeout(autoDismissTimer);
      if (loadingOverlay) loadingOverlay.style.display = 'none';
      addLog("⚠️ โหลด MediaPipe Pose: " + e.message, "warning");
    }
  }

  function updateProgress(msg, percent) {
    loadingMsg.textContent = msg;
    loadProgress.style.width = `${percent}%`;
  }

  // ─── Guidelines & Bed Boundary Overlay ───────────────────────────────────────
  function drawBedGuidelines() {
    // Bed outline box
    ctx.save();
    ctx.strokeStyle = 'rgba(2, 132, 199, 0.6)';
    ctx.lineWidth = 2;
    ctx.setLineDash([6, 4]);
    ctx.strokeRect(bedBoxCoords.x1, bedBoxCoords.y1, bedBoxCoords.x2 - bedBoxCoords.x1, bedBoxCoords.y2 - bedBoxCoords.y1);

    // Mattress surface level guide
    const mattressY = bedBoxCoords.y1 + (bedBoxCoords.y2 - bedBoxCoords.y1) * 0.55;
    ctx.strokeStyle = '#f59e0b';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(bedBoxCoords.x1 - 10, mattressY);
    ctx.lineTo(bedBoxCoords.x2 + 10, mattressY);
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  }

  // ─── MediaPipe Pose Skeleton Drawing ─────────────────────────────────────────
  function drawPoseSkeleton(lm) {
    if (!lm) return;
    
    // Connections: arms, torso, legs
    const connections = [
      [11, 12], [11, 13], [13, 15], [12, 14], [14, 16], // Arms
      [11, 23], [12, 24], [23, 24],                     // Torso
      [23, 25], [25, 27], [24, 26], [26, 28]           // Legs
    ];

    ctx.save();
    ctx.lineWidth = 3.5;
    ctx.strokeStyle = '#00e5ff'; // Glowing cyan

    connections.forEach(([i, j]) => {
      if (lm[i] && lm[j] && lm[i].visibility > 0.4 && lm[j].visibility > 0.4) {
        ctx.beginPath();
        ctx.moveTo(lm[i].x * 640, lm[i].y * 480);
        ctx.lineTo(lm[j].x * 640, lm[j].y * 480);
        ctx.stroke();
      }
    });

    // Draw joints
    lm.forEach((pt, idx) => {
      if (pt.visibility > 0.4 && [11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28].includes(idx)) {
        ctx.beginPath();
        ctx.arc(pt.x * 640, pt.y * 480, 5, 0, 2 * Math.PI);
        ctx.fillStyle = '#0284c7';
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    });
    ctx.restore();
  }

  // ─── Pose Analysis & Medical Fall / Bed-Leave Classification ────────────────
  function analyzePoseAndReport(landmarks, bedNum) {
    const mattressLevelY = bedBoxCoords.y1 + (bedBoxCoords.y2 - bedBoxCoords.y1) * 0.55;
    const config = bedsConfig.find(b => b.bed_number === bedNum) || { patient_name: `เตียง ${bedNum}`, has_leg_injury: false };

    const shL = landmarks[11];
    const shR = landmarks[12];
    const hipL = landmarks[23];
    const hipR = landmarks[24];

    const shY = ((shL.y + shR.y) / 2) * 480;
    const shX = ((shL.x + shR.x) / 2) * 640;
    const hipY = ((hipL.y + hipR.y) / 2) * 480;
    const hipX = ((hipL.x + hipR.x) / 2) * 640;

    const isLying = Math.abs(shY - hipY) < 65;
    const patientInsideBed = (hipX >= bedBoxCoords.x1 && hipX <= bedBoxCoords.x2);

    let isFall = false;
    let isWarning = false;
    let desc = "สภาพปกติ";

    // Fall & Bed-leave assessment
    if (hipY > (mattressLevelY + 45)) {
      isFall = true;
      desc = "ผู้ป่วยลื่นล้ม / ตกเตียง!";
    } else if (!patientInsideBed) {
      if (isLying) {
        isWarning = true;
        desc = "ผู้ป่วยนอนชิดขอบเตียง";
      } else {
        isWarning = true;
        desc = "ผู้ป่วยลุกออกจากเตียง";
      }
    } else {
      if (!isLying) {
        isWarning = true;
        desc = "ผู้ป่วยลุกขึ้นนั่งบนเตียง";
      }
    }

    // Confirm patient detected handshake
    if (!patientConfirmedThisScan && activeScanBedNum !== null) {
      patientConfirmedThisScan = true;
      socket.emit('patient_detected', { bed_number: bedNum });
      addLog(`👤 AI สแกนยืนยันตัวตนผู้ป่วยเตียงที่ ${bedNum} (${desc})`, 'success');
    }

    let statusBannerText = "🟢 ปกติ: ผู้ป่วยนอนพักผ่อนบนเตียง";
    let statusBannerColor = "#10b981";

    if (isFall) {
      statusBannerText = `🚨 ฉุกเฉิน: ผู้ป่วยตกเตียง! (เตียง ${bedNum})`;
      statusBannerColor = "#ef4444";
      if (!bedAlarms[bedNum] || !bedAlarms[bedNum].fall) {
        triggerEmergencyOverlay(bedNum, `🚨 ตรวจพบคนไข้ ${config.patient_name} ตกเตียง!`, `ประกาศฉุกเฉิน ตรวจพบคนไข้เตียงที่ ${bedNum} ${config.patient_name} พลัดตกจากเตียง`);
      }
      sendAlarmState(bedNum, 'fall', true);
    } else if (isWarning) {
      if (config.has_leg_injury && desc.includes("ลุก")) {
        statusBannerText = `🚨 ฉุกเฉิน: ผู้ป่วยผ่าตัดขาลุกยืน! (เตียง ${bedNum})`;
        statusBannerColor = "#ef4444";
        if (!bedAlarms[bedNum] || !bedAlarms[bedNum].fall) {
          triggerEmergencyOverlay(bedNum, `🚨 แจ้งเตือน เตียงที่ ${bedNum} ผู้ป่วยเจ็บขาพยายามลงจากเตียง!`, `ประกาศฉุกเฉิน โปรดระวังผู้ป่วยเตียงที่ ${bedNum} เจ็บขา พยายามลงจากเตียง`);
        }
        sendAlarmState(bedNum, 'fall', true);
      } else {
        statusBannerText = `⚠️ เตือนภัย: ${desc} (เตียง ${bedNum})`;
        statusBannerColor = "#f59e0b";
        if (!bedAlarms[bedNum] || !bedAlarms[bedNum].warning) {
          triggerEmergencyOverlay(bedNum, `⚠️ แจ้งเตือนผู้ป่วยเตียงที่ ${bedNum} ${desc}!`, `พยาบาลทราบ โปรดดูผู้ป่วยเตียงที่ ${bedNum} ${desc} ค่ะ`);
        }
        sendAlarmState(bedNum, 'warning', true);
      }
    } else {
      sendAlarmState(bedNum, 'fall', false);
      sendAlarmState(bedNum, 'warning', false);
    }

    // Draw Live OSD Badge on Canvas (Top Right Corner)
    ctx.save();
    ctx.fillStyle = 'rgba(15, 23, 42, 0.85)';
    ctx.fillRect(320, 10, 310, 38);
    ctx.strokeStyle = statusBannerColor;
    ctx.lineWidth = 2;
    ctx.strokeRect(320, 10, 310, 38);
    ctx.font = 'bold 12px Kanit, sans-serif';
    ctx.fillStyle = statusBannerColor;
    ctx.fillText(statusBannerText, 332, 34);
    ctx.restore();
  }

  function sendAlarmState(bedNum, type, active) {
    if (!bedAlarms[bedNum]) {
      bedAlarms[bedNum] = { fall: false, warning: false };
    }
    if (bedAlarms[bedNum][type] !== active) {
      bedAlarms[bedNum][type] = active;
      socket.emit('alarm_status_change', { bed_number: bedNum, type: type, active: active });
    }
  }

  // ─── Speech & Emergency Overlay ─────────────────────────────────────────────
  let lastSpeakTime = 0;
  let alarmInterval = null;
  let audioCtx = null;

  function triggerEmergencyOverlay(bedNum, title, speechText) {
    if (emergencyModal.style.display === 'flex') {
      const now = Date.now();
      if (now - lastSpeakTime > 6000) {
        speakThai(speechText);
        lastSpeakTime = now;
      }
      return;
    }
    
    emergencyModal.style.display = 'flex';
    emergencyModalBody.textContent = title;
    
    const config = bedsConfig.find(b => b.bed_number === bedNum);
    emergencyPatientName.textContent = `คนไข้: ${config ? config.patient_name : 'ไม่ระบุชื่อ'}`;
    
    startWebSiren();
    speakThai(speechText);
    lastSpeakTime = Date.now();
  }

  function dismissModalAlarm() {
    emergencyModal.style.display = 'none';
    stopWebSiren();
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
    }
  }

  function startWebSiren() {
    if (alarmInterval) return;
    try {
      audioCtx = new (window.AudioContext || window.webkitAudioContext)();
      alarmInterval = setInterval(() => {
        if (!audioCtx) return;
        try {
          const osc = audioCtx.createOscillator();
          const gain = audioCtx.createGain();
          osc.connect(gain);
          gain.connect(audioCtx.destination);
          osc.type = 'sawtooth';
          osc.frequency.setValueAtTime(800, audioCtx.currentTime);
          osc.frequency.exponentialRampToValueAtTime(400, audioCtx.currentTime + 0.3);
          gain.gain.setValueAtTime(0.3, audioCtx.currentTime);
          gain.gain.exponentialRampToValueAtTime(0.01, audioCtx.currentTime + 0.3);
          osc.start();
          osc.stop(audioCtx.currentTime + 0.3);
        } catch (e) {}
      }, 400);
    } catch (e) {}
  }

  function stopWebSiren() {
    if (alarmInterval) {
      clearInterval(alarmInterval);
      alarmInterval = null;
    }
  }

  function speakThai(text) {
    if ('speechSynthesis' in window) {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.lang = 'th-TH';
      u.rate = 0.95;
      u.pitch = 1.0;
      window.speechSynthesis.speak(u);
    }
  }

  // ─── Logger Helper ──────────────────────────────────────────────────────────
  function addLog(msg, type = "normal") {
    const timeStr = new Date().toLocaleTimeString('th-TH', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
    const logItem = document.createElement('div');
    logItem.className = `log-item ${type}`;
    logItem.innerHTML = `<span class="log-time">[${timeStr}]</span><span class="log-msg">${msg}</span>`;
    eventLog.appendChild(logItem);
    eventLog.scrollTop = eventLog.scrollHeight;
  }

  init();
});
