// ========== State ==========
let state = {
  autoNext: true,
  currentTab: "home",
  selectedFile: null,
  quizSession: null,
  quizTimer: null,
  quizStartTime: 0,
  answerSubmitted: false,
  selectedMode: "sequential",
  selectedOption: null
};


// ========== Custom Dialog ==========
function showAlert(msg) {
  return new Promise(resolve => {
    document.getElementById("dialog-msg").textContent = msg;
    document.getElementById("dialog-btns").innerHTML = '<button class="btn btn-primary" id="dialog-ok">确定</button>';
    document.getElementById("custom-dialog").style.display = "flex";
    document.getElementById("dialog-ok").onclick = () => {
      document.getElementById("custom-dialog").style.display = "none";
      resolve();
    };
  });
}

function showConfirm(msg) {
  return new Promise(resolve => {
    document.getElementById("dialog-msg").textContent = msg;
    document.getElementById("dialog-btns").innerHTML = '<button class="btn btn-outline" id="dialog-cancel">取消</button><button class="btn btn-primary" id="dialog-ok">确定</button>';
    document.getElementById("custom-dialog").style.display = "flex";
    document.getElementById("dialog-ok").onclick = () => {
      document.getElementById("custom-dialog").style.display = "none";
      resolve(true);
    };
    document.getElementById("dialog-cancel").onclick = () => {
      document.getElementById("custom-dialog").style.display = "none";
      resolve(false);
    };
  });
}
// ========== Navigation ==========
document.querySelectorAll(".nav-btn").forEach(btn => {
  btn.addEventListener("click", () => {
    const tab = btn.dataset.tab;
    switchTab(tab);
  });
});

function switchTab(tab) {
  state.currentTab = tab;
  document.querySelectorAll(".nav-btn").forEach(b => b.classList.remove("active"));
  document.querySelectorAll(".tab").forEach(t => t.classList.remove("active"));
  document.querySelector(`.nav-btn[data-tab="${tab}"]`).classList.add("active");
  const tabEl = document.getElementById(`tab-${tab}`);
  if (tabEl) tabEl.classList.add("active");

  if (tab === "banks") loadBanks();
  if (tab === "errors") loadErrorBooks();
  if (tab === "settings") loadConfig();
  if (tab === "quiz" && !state.quizSession) showQuizStart();
}

// ========== File Upload ==========
const uploadArea = document.getElementById("upload-area");
const fileInput = document.getElementById("file-input");
const uploadInfo = document.getElementById("upload-info");
const fileNameEl = document.getElementById("file-name");
const btnParse = document.getElementById("btn-parse");
const previewCard = document.getElementById("preview-card");

uploadArea.addEventListener("click", () => fileInput.click());
uploadArea.addEventListener("dragover", e => { e.preventDefault(); uploadArea.classList.add("dragover"); });
uploadArea.addEventListener("dragleave", () => uploadArea.classList.remove("dragover"));
uploadArea.addEventListener("drop", e => {
  e.preventDefault();
  uploadArea.classList.remove("dragover");
  if (e.dataTransfer.files.length) handleFile(e.dataTransfer.files[0]);
});
fileInput.addEventListener("change", () => {
  if (fileInput.files.length) handleFile(fileInput.files[0]);
});

document.getElementById("btn-clear-file").addEventListener("click", () => {
  state.selectedFile = null;
  fileInput.value = "";
  uploadInfo.style.display = "none";
  btnParse.disabled = true;
  previewCard.style.display = "none";
});

function handleFile(file) {
  if (!file.name.endsWith(".txt") && !file.name.endsWith(".md") && !file.name.endsWith(".docx")) {
    showAlert("暂支持 .txt / .md / .docx 格式文件");
    return;
  }
  state.selectedFile = file;
  fileNameEl.textContent = file.name;
  uploadInfo.style.display = "flex";
  btnParse.disabled = false;
  document.getElementById("bank-name").placeholder = `留空则使用"${file.name.replace(/\.[^.]+$/, "")}"`;
}

// ========== Parse ==========
btnParse.addEventListener("click", async () => {
  if (!state.selectedFile) return;

  const bankName = document.getElementById("bank-name").value.trim();
  const progress = document.getElementById("parse-progress");
  const result = document.getElementById("parse-result");

  btnParse.disabled = true;
  progress.style.display = "flex";
  result.style.display = "none";
  previewCard.style.display = "none";

  const formData = new FormData();
  formData.append("file", state.selectedFile);
  if (bankName) formData.append("name", bankName);
  const apiKey = localStorage.getItem("deepseek_api_key") || "";
  formData.append("api_key", apiKey);

  try {
    const res = await fetch("/api/parse", { method: "POST", body: formData });
    const data = await res.json();

    if (data.success) {
      result.style.display = "block";
      result.className = "parse-result";
      result.innerHTML = `解析成功！题库 <strong>${data.bank.name}</strong> 共解析出 <strong>${data.bank.total_questions}</strong> 道题（选择题 ${data.bank.choice_count}，主观题 ${data.bank.subjective_count}）`;
      showPreview(data.bank.id);
    } else {
      result.style.display = "block";
      result.className = "parse-result error";
      result.innerHTML = `× ${data.error}`;
      if (data.need_api_key) {
        setTimeout(() => switchTab("settings"), 800);
      }
    }
  } catch (err) {
    result.style.display = "block";
    result.className = "parse-result error";
    result.innerHTML = `× 网络错误: ${err.message}`;
  } finally {
    progress.style.display = "none";
    btnParse.disabled = false;
  }
});

async function showPreview(bankId) {
  const res = await fetch(`/api/banks/${bankId}`);
  const data = await res.json();
  const bank = data.bank;
  const questions = bank.questions.slice(0, 5);
  let html = `<p>共 <strong>${bank.total_questions}</strong> 道题，预览前 5 道：</p>`;
  questions.forEach((q, i) => {
    html += `<div style="margin-top:12px;padding:10px;background:#f8fafc;border-radius:6px;font-size:13px">`;
    html += `<strong>${i+1}.</strong> [${q.type==="choice"?"选择题":"主观题"}] ${q.question}`;
    if (q.type === "choice" && q.options) {
      html += `<div style="color:#64748b;margin-top:4px">${q.options.join(" | ")} | <span style="color:#10b981">答案: ${q.answer}</span></div>`;
    } else if (q.type === "subjective") {
      html += `<div style="color:#64748b;margin-top:4px">答案: ${q.answer}</div>`;
    }
    html += `</div>`;
  });
  previewCard.style.display = "block";
  document.getElementById("preview-content").innerHTML = html;
}

// ========== Banks ==========
async function loadBanks() {
  const list = document.getElementById("bank-list");
  try {
    const res = await fetch("/api/banks");
    const data = await res.json();
    if (data.banks.length === 0) {
      list.innerHTML = '<p class="empty">暂无题库，去首页上传吧！</p>';
      return;
    }
    list.innerHTML = data.banks.map(b => `
      <div class="bank-item">
        <div class="bank-item-info">
          <div class="bank-item-name">${esc(b.name)}</div>
          <div class="bank-item-meta">
            ${b.total_questions} 题 | 选择 ${b.choice_count} · 主观 ${b.subjective_count} | ${fmtDate(b.created_at)}
          </div>
        </div>
        <div class="bank-item-actions">
          <button class="btn btn-sm btn-primary" onclick="startBankQuiz('${b.id}')">刷题</button>
          <button class="btn btn-sm btn-outline" onclick="showHistory('${b.id}')">统计</button>
          <button class="btn btn-sm btn-outline" onclick="viewBank('${b.id}')">预览</button>
          <button class="btn btn-sm btn-outline" style="color:#ef4444" onclick="deleteBank('${b.id}')">🗑</button>
        </div>
      </div>
    `).join("");
  } catch (err) {
    list.innerHTML = '<p class="empty">加载失败，请检查网络</p>';
  }
}

async function showHistory(bankId) {
  try {
    const res = await fetch(`/api/banks/${bankId}/history`);
    const data = await res.json();
    if (!data.summary) {
      showAlert("该题库暂无刷题记录");
      return;
    }
    const s = data.summary;
    const totalMin = Math.floor(s.total_time / 60);
    const totalSec = Math.round(s.total_time % 60);
    let html = `<h3>刷题统计</h3>
      <div class="result-stats" style="margin-bottom:16px">
        <div class="stat-item"><div class="stat-value">${s.total_sessions}</div><div class="stat-label">刷题次数</div></div>
        <div class="stat-item"><div class="stat-value good">${s.avg_accuracy}%</div><div class="stat-label">平均正确率</div></div>
        <div class="stat-item"><div class="stat-value">${s.avg_score}</div><div class="stat-label">平均得分</div></div>
        <div class="stat-item"><div class="stat-value good">${s.best_accuracy}%</div><div class="stat-label">最高正确率</div></div>
        <div class="stat-item"><div class="stat-value">${s.best_score}</div><div class="stat-label">最高得分</div></div>
        <div class="stat-item"><div class="stat-value">${totalMin}:${String(totalSec).padStart(2,"0")}</div><div class="stat-label">累计用时</div></div>
      </div>
      <h4 style="margin-bottom:8px">历次记录</h4>
      <div style="max-height:250px;overflow-y:auto">`;
    data.history.slice().reverse().forEach((h, i) => {
      const m = Math.floor(h.total_time / 60);
      const sec = Math.round(h.total_time % 60);
      html += `<div style="padding:8px 10px;margin-bottom:4px;background:#f8fafc;border-radius:6px;font-size:13px;display:flex;justify-content:space-between;align-items:center">
        <span><strong>#${data.history.length - i}</strong> ${h.mode==="random"?"随机":"顺序"} ${fmtDate(h.timestamp)}</span>
        <span>${h.correct}/${h.wrong} | ${h.accuracy}% | ${h.score}分 | ${m}:${String(sec).padStart(2,"0")}</span>
      </div>`;
    });
    html += `</div>`;
    const existing = document.querySelector(".hist-modal");
    if (existing) existing.remove();
    const modal = document.createElement("div");
    modal.className = "modal-overlay hist-modal";
    modal.innerHTML = `<div class="modal">${html}<button class="btn btn-outline btn-full" style="margin-top:16px" onclick="this.closest('.modal-overlay').remove()">关闭</button></div>`;
    document.body.appendChild(modal);
    modal.addEventListener("click", e => { if (e.target === modal) modal.remove(); });
  } catch (err) {
    showAlert("加载统计失败: " + err.message);
  }
}


async function deleteBank(id) {
  if (!await showConfirm("确定删除此题库？相关的错题本也会被删除。")) return;
  await fetch(`/api/banks/${id}`, { method: "DELETE" });
  loadBanks();
}

async function viewBank(id) {
  const res = await fetch(`/api/banks/${id}`);
  const data = await res.json();
  const bank = data.bank;
  let html = `<h3>${esc(bank.name)}</h3><p style="color:#64748b;margin-bottom:12px">共 ${bank.total_questions} 题</p>`;
  bank.questions.forEach((q, i) => {
    html += `<div style="margin-bottom:10px;padding:10px;background:#f8fafc;border-radius:6px;font-size:13px">`;
    html += `<strong>${i+1}.</strong> [${q.type==="choice"?"选择":"主观"}] ${esc(q.question)}`;
    if (q.type === "choice" && q.options) {
      html += `<div style="color:#64748b;margin-top:4px">选项: ${q.options.join(" | ")}</div>`;
      html += `<div style="color:#10b981;margin-top:2px">答案: ${q.answer}</div>`;
    } else if (q.type === "subjective") {
      html += `<div style="color:#10b981;margin-top:2px">答案: ${esc(q.answer)}</div>`;
    }
    html += `</div>`;
  });
  const existing = document.querySelector(".view-modal");
  if (existing) existing.remove();
  const modal = document.createElement("div");
  modal.className = "modal-overlay view-modal";
  modal.innerHTML = `<div class="modal"><div style="max-height:60vh;overflow-y:auto">${html}</div><button class="btn btn-outline btn-full" style="margin-top:16px" onclick="this.closest('.modal-overlay').remove()">关闭</button></div>`;
  document.body.appendChild(modal);
  modal.addEventListener("click", e => { if (e.target === modal) modal.remove(); });
}

// ========== Quiz ==========
function showQuizStart() {
  const qb = document.getElementById("quiz-body");
  qb.innerHTML = `
    <div class="start-quiz-card">
      <h3>请先从题库列表选择题库</h3>
      <p>在"题库"标签页中选择要刷的题库</p>
    </div>
  `;
}

let pendingQuizBankId = null;
let pendingQuizErrorBookId = null;
let pendingQuizSource = "bank";

function startBankQuiz(bankId) {
  pendingQuizBankId = bankId;
  pendingQuizSource = "bank";
  showModeSelection(bankId, null, "bank");
}

function startErrorQuiz(errorBookId) {
  pendingQuizErrorBookId = errorBookId;
  pendingQuizSource = "error_book";
  showModeSelection(null, errorBookId, "error_book");
}

function showModeSelection(bankId, errorBookId, source) {
  switchTab("quiz");
  document.getElementById("nav-quiz").style.display = "";
  document.getElementById("quiz-timer").textContent = "00:00";

  const qb = document.getElementById("quiz-body");
  const modeLabel = source === "error_book" ? "错题重练" : "题库刷题";
  qb.innerHTML = `
    <div class="start-quiz-card">
      <h3>${modeLabel}</h3>
      <p>请选择刷题模式</p>
      <div class="mode-select">
        <button class="mode-btn ${state.selectedMode==='sequential'?'selected':''}" data-mode="sequential">
          <span class="mode-icon">≡</span>顺序模式
        </button>
        <button class="mode-btn ${state.selectedMode==='random'?'selected':''}" data-mode="random">
          <span class="mode-icon">⇄</span>随机模式
        </button>
      </div>
      <button class="btn btn-primary btn-full" id="btn-start-quiz">开始答题</button>
    </div>
  `;

  // Mode selection
  document.querySelectorAll(".mode-btn").forEach(btn => {
    btn.addEventListener("click", () => {
      state.selectedMode = btn.dataset.mode;
      document.querySelectorAll(".mode-btn").forEach(b => b.classList.remove("selected"));
      btn.classList.add("selected");
    });
  });

  // Start button
  document.getElementById("btn-start-quiz").addEventListener("click", async () => {
    await startQuiz(source);
  });
}

async function startQuiz(source) {
  const body = {
    mode: state.selectedMode,
    source: source
  };
  if (source === "bank") body.bank_id = pendingQuizBankId;
  else body.error_book_id = pendingQuizErrorBookId;

  try {
    const res = await fetch("/api/quiz/start", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body)
    });
    const data = await res.json();
    if (data.error) { showAlert(data.error); return; }

    state.quizSession = data.session_id;
    state.quizStartTime = Date.now();
    state.answerSubmitted = false;
    document.getElementById("quiz-mode-label").textContent =
      state.selectedMode === "random" ? "随机模式" : "顺序模式";
    document.getElementById("quiz-header-right").innerHTML = `
      <label class="auto-next-label" title="答对后自动跳转下一题">
        <input type="checkbox" id="auto-next-check" ${state.autoNext ? "checked" : ""}>
        <span>自动下一题</span>
      </label>
      <button class="btn btn-sm btn-outline" id="btn-exit-quiz" style="color:#ef4444">退出</button>
    `;
    document.getElementById("auto-next-check").addEventListener("change", e => {
      state.autoNext = e.target.checked;
    });
    document.getElementById("btn-exit-quiz").addEventListener("click", exitQuiz);

    renderQuestion(data.first_question);
    startTimer();
  } catch (err) {
    showAlert("启动刷题失败: " + err.message);
  }
}

function renderQuestion(q) {
  state.answerSubmitted = false;
  state.selectedOption = null;
  document.getElementById("quiz-progress").textContent = `${q.index + 1} / ${q.total}`;

  const qb = document.getElementById("quiz-body");
  let html = `
    <span class="question-type ${q.type}">${q.type === "choice" ? "选择题" : "主观题"}</span>
    <div class="question-text">${esc(q.question)}</div>
  `;

  if (q.type === "choice" && q.options) {
    html += '<div class="options">';
    q.options.forEach((opt, i) => {
      const letter = String.fromCharCode(65 + i);
      html += `
        <div class="option" data-letter="${letter}">
          <span class="option-letter">${letter}</span>
          <span>${esc(opt.replace(/^[A-D][.、．)\s]+/, ""))}</span>
        </div>
      `;
    });
    html += '</div>';
    html += '<button class="btn btn-primary btn-full btn-next" id="btn-submit" disabled>提交答案</button>';
    html += '<div class="feedback" id="feedback"></div>';
  } else {
    html += '<textarea class="subjective-input" id="subjective-answer" placeholder="请输入你的答案..."></textarea>';
    html += '<button class="btn btn-primary btn-full btn-next" id="btn-submit">提交答案</button>';
    html += '<div class="feedback" id="feedback"></div>';
  }

  qb.innerHTML = html;

  // Option click handlers
  document.querySelectorAll(".option").forEach(opt => {
    opt.addEventListener("click", () => {
      if (state.answerSubmitted) return;
      document.querySelectorAll(".option").forEach(o => o.classList.remove("selected"));
      opt.classList.add("selected");
      state.selectedOption = opt.dataset.letter;
      document.getElementById("btn-submit").disabled = false;
    });
  });

  // Submit button
  document.getElementById("btn-submit").addEventListener("click", submitAnswer);

  // Keyboard shortcuts
  document.addEventListener("keydown", handleQuizKeyboard);
}

function handleQuizKeyboard(e) {
  if (state.currentTab !== "quiz" || state.answerSubmitted) return;
  const key = e.key.toUpperCase();
  if (["A", "B", "C", "D", "E", "F"].includes(key)) {
    const opt = document.querySelector(`.option[data-letter="${key}"]`);
    if (opt) {
      document.querySelectorAll(".option").forEach(o => o.classList.remove("selected"));
      opt.classList.add("selected");
      state.selectedOption = key;
      document.getElementById("btn-submit").disabled = false;
    }
  }
  if (e.key === "Enter") {
    const btn = document.getElementById("btn-submit");
    if (btn && !btn.disabled) btn.click();
  }
}


async function exitQuiz() {
  if (!await showConfirm("确定要退出答题吗？已作答的题目将保留记录。")) return;
  stopTimer();
  document.removeEventListener("keydown", handleQuizKeyboard);
  try {
    const res = await fetch(`/api/quiz/exit/${state.quizSession}`, { method: "POST" });
    const data = await res.json();
    state.quizSession = null;
    document.getElementById("nav-quiz").style.display = "none";
    renderResultModal(data);
  } catch (err) {
    showAlert("退出失败: " + err.message);
  }
}
async function submitAnswer() {
  if (state.answerSubmitted) return;
  document.removeEventListener("keydown", handleQuizKeyboard);

  let answer;
  const questionType = document.querySelector(".question-type");
  if (questionType && questionType.classList.contains("choice")) {
    if (!state.selectedOption) return;
    answer = state.selectedOption;
  } else {
    answer = document.getElementById("subjective-answer")?.value || "";
  }

  state.answerSubmitted = true;

  // Disable all options/input
  document.querySelectorAll(".option").forEach(o => o.style.pointerEvents = "none");
  const textarea = document.getElementById("subjective-answer");
  if (textarea) textarea.disabled = true;
  document.getElementById("btn-submit").style.display = "none";

  try {
    const res = await fetch("/api/quiz/answer", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ session_id: state.quizSession, answer })
    });
    const data = await res.json();

    const feedback = document.getElementById("feedback");
    if (data.is_correct) {
      feedback.className = "feedback correct";
      feedback.textContent = "回答正确";
      // Highlight correct option
      if (questionType && questionType.classList.contains("choice")) {
        const correctOpt = document.querySelector(`.option[data-letter="${answer.toUpperCase()}"]`);
        if (correctOpt) correctOpt.classList.add("correct");
      }
    } else {
      feedback.className = "feedback wrong";
      feedback.innerHTML = `回答错误，正确答案是：<strong>${data.correct_answer}</strong>`;
      // Highlight wrong and correct
      if (questionType && questionType.classList.contains("choice")) {
        const wrongOpt = document.querySelector(`.option[data-letter="${answer.toUpperCase()}"]`);
        if (wrongOpt) wrongOpt.classList.add("wrong");
        const correctOpt = document.querySelector(`.option[data-letter="${data.correct_answer.toUpperCase()}"]`);
        if (correctOpt) correctOpt.classList.add("correct");
      }
    }

    // Next button or finish (auto-next)
    if (data.is_finished) {
      const qb = document.getElementById("quiz-body");
      qb.insertAdjacentHTML('beforeend', '<button class="btn btn-primary btn-full" style="margin-top:12px" id="btn-show-result">查看结果</button>');
      document.getElementById("btn-show-result").addEventListener("click", showResult);
      stopTimer();
    } else if (data.is_correct && state.autoNext) {
      setTimeout(() => loadNextQuestion(data.current_index), 800);
    } else {
      const qb = document.getElementById("quiz-body");
      qb.insertAdjacentHTML('beforeend', '<button class="btn btn-primary btn-full" style="margin-top:12px" id="btn-next">下一题</button>');
      document.getElementById("btn-next").addEventListener("click", () => loadNextQuestion(data.current_index));
    }
  } catch (err) {
    showAlert("提交失败: " + err.message);
  }
}

async function loadNextQuestion(index) {
  document.removeEventListener("keydown", handleQuizKeyboard);
  try {
    const res = await fetch(`/api/quiz/question/${state.quizSession}/${index}`);
    const data = await res.json();
    if (data.error) { showAlert(data.error); return; }
    renderQuestion(data);
  } catch (err) {
    showAlert("加载题目失败: " + err.message);
  }
}

async function showResult() {
  stopTimer();
  try {
    const res = await fetch(`/api/quiz/result/${state.quizSession}`);
    const data = await res.json();
    state.quizSession = null;
    document.getElementById("nav-quiz").style.display = "none";
    renderResultModal(data);
  } catch (err) {
    showAlert("获取结果失败: " + err.message);
  }
}

function renderResultModal(data) {
    const minutes = Math.floor(data.total_time / 60);
    const seconds = Math.round(data.total_time % 60);

    document.getElementById("result-stats").innerHTML = `
      <div class="stat-item">
        <div class="stat-value ${data.accuracy >= 60 ? 'good' : 'bad'}">${data.accuracy}%</div>
        <div class="stat-label">正确率</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${data.score}</div>
        <div class="stat-label">得分（百分制）</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${data.correct}</div>
        <div class="stat-label">正确题数</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${data.wrong}</div>
        <div class="stat-label">错误题数</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${minutes}:${String(seconds).padStart(2,'0')}</div>
        <div class="stat-label">总用时</div>
      </div>
      <div class="stat-item">
        <div class="stat-value">${data.total}</div>
        <div class="stat-label">总题数</div>
      </div>
    `;

    let detailsHtml = "";
    data.details.forEach((d, i) => {
      const cls = d.is_correct ? "correct" : "wrong";
      const icon = d.is_correct ? "✓" : "✗";
      let optionsHtml = "";
      if (d.type === "choice" && d.options && d.options.length) {
        optionsHtml = '<div style="display:flex;flex-wrap:wrap;gap:6px;margin-top:6px">';
        d.options.forEach((opt, oi) => {
          const letter = String.fromCharCode(65 + oi);
          const text = opt.replace(/^[A-D][.、．)\s]+/, "");
          let style = "padding:2px 8px;border-radius:4px;font-size:12px;background:#f1f5f9;";
          if (letter === d.correct_answer.toUpperCase()) {
            style += "background:#dcfce7;color:#166534;font-weight:600;border:1px solid #86efac;";
          } else if (!d.is_correct && letter === d.user_answer.toUpperCase()) {
            style += "background:#fee2e2;color:#991b1b;font-weight:600;border:1px solid #fca5a5;";
          }
          optionsHtml += '<span style="' + style + '">' + letter + ". " + esc(text) + '</span>';
        });
        optionsHtml += '</div>';
      }
      let answerLine = d.type === "subjective"
        ? '<div style="font-size:12px;color:#64748b;margin-top:2px">你的答案: ' + esc(d.user_answer) + ' | 正确答案: ' + esc(d.correct_answer) + '</div>'
        : optionsHtml;
      detailsHtml += '<div class="result-detail-item ' + cls + '"><span class="result-detail-icon">' + icon + '</span><div><strong>' + (i+1) + '.</strong> ' + esc(d.question) + answerLine + '<div style="font-size:11px;color:#94a3b8;margin-top:2px">用时: ' + d.time_spent + 's</div></div></div>';
    });
    document.getElementById("result-details").innerHTML = detailsHtml;

    document.getElementById("result-modal").style.display = "flex";

    const closeAndGoHome = () => {
      document.getElementById("result-modal").style.display = "none";
      state.quizSession = null;
      document.getElementById("nav-quiz").style.display = "none";
      switchTab("home");
    };

    document.getElementById("btn-close-result").onclick = closeAndGoHome;

    document.getElementById("result-modal").onclick = (e) => {
      if (e.target === document.getElementById("result-modal")) closeAndGoHome();
    };
}

// ========== Timer ==========
function startTimer() {
  state.quizStartTime = Date.now();
  if (state.quizTimer) clearInterval(state.quizTimer);
  state.quizTimer = setInterval(() => {
    const elapsed = Math.floor((Date.now() - state.quizStartTime) / 1000);
    const m = Math.floor(elapsed / 60);
    const s = elapsed % 60;
    document.getElementById("quiz-timer").textContent = `${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
  }, 1000);
}

function stopTimer() {
  if (state.quizTimer) { clearInterval(state.quizTimer); state.quizTimer = null; }
}

// ========== Error Books ==========
async function loadErrorBooks() {
  const list = document.getElementById("error-list");
  try {
    const res = await fetch("/api/errors");
    const data = await res.json();
    if (data.error_books.length === 0) {
      list.innerHTML = '<p class="empty">暂无错题记录，去刷题吧！</p>';
      return;
    }
    list.innerHTML = data.error_books.map(eb => `
      <div class="error-item">
        <div class="bank-item-info">
          <div class="bank-item-name">${esc(eb.bank_name || "未知题库")}</div>
          <div class="bank-item-meta">
            ${eb.total_wrong} 道错题 | 模式: ${eb.mode==="random"?"随机":"顺序"} | ${fmtDate(eb.updated_at || eb.created_at)}
          </div>
        </div>
        <div class="error-item-actions">
          <button class="btn btn-sm btn-primary" onclick="startErrorQuiz('${eb.id}')">重练</button>
          <button class="btn btn-sm btn-outline" style="color:#ef4444" onclick="deleteErrorBook('${eb.id}')">🗑</button>
        </div>
      </div>
    `).join("");
  } catch (err) {
    list.innerHTML = '<p class="empty">加载失败</p>';
  }
}

async function deleteErrorBook(id) {
  if (!await showConfirm("确定删除此错题本？")) return;
  await fetch(`/api/errors/${id}`, { method: "DELETE" });
  loadErrorBooks();
}

// ========== Settings ==========
function loadConfig() {
  const inputEl = document.getElementById("api-key");
  const savedKey = localStorage.getItem("deepseek_api_key") || "";
  let displayEl = document.getElementById("api-key-display");
  if (savedKey) {
    const masked = savedKey.length > 10
      ? savedKey.substring(0, 5) + "*".repeat(savedKey.length - 10) + savedKey.substring(savedKey.length - 5)
      : "****";
    if (!displayEl) {
      displayEl = document.createElement("div");
      displayEl.id = "api-key-display";
      displayEl.className = "api-key-display";
      inputEl.parentNode.insertBefore(displayEl, inputEl);
    }
    displayEl.innerHTML = "当前 Key: <strong>" + esc(masked) + "</strong>";
    displayEl.style.display = "block";
    inputEl.placeholder = "输入新 Key 以切换...";
  } else {
    if (displayEl) displayEl.style.display = "none";
    inputEl.placeholder = "sk-...";
  }
}

document.getElementById("btn-save-config").addEventListener("click", () => {
  const apiKey = document.getElementById("api-key").value.trim();
  if (!apiKey) { showConfigStatus("请输入 API Key", "error"); return; }
  localStorage.setItem("deepseek_api_key", apiKey);
  showConfigStatus("API Key 已保存（仅存储在此浏览器）", "success");
  document.getElementById("api-key").value = "";
  loadConfig();
});

function showConfigStatus(msg, type) {
  const el = document.getElementById("config-status");
  el.textContent = msg;
  el.className = "config-status " + type;
  el.style.display = "block";
  setTimeout(() => { el.style.display = "none"; }, 3000);
}

// ========== Helpers ==========
function esc(str) {
  if (!str) return "";
  const div = document.createElement("div");
  div.textContent = str;
  return div.innerHTML;
}

function fmtDate(iso) {
  const d = new Date(iso);
  return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,"0")}-${String(d.getDate()).padStart(2,"0")} ${String(d.getHours()).padStart(2,"0")}:${String(d.getMinutes()).padStart(2,"0")}`;
}

// ========== Init ==========
switchTab("home");
