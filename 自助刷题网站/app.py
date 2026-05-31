import os
import json
import uuid
import time
import random
from datetime import datetime
from flask import Flask, render_template, request, jsonify, send_from_directory
from openai import OpenAI
from docx import Document


app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 16 * 1024 * 1024  # 16MB max upload

DATA_DIR = os.path.join(os.path.dirname(os.path.abspath(__file__)), "data")
BANKS_DIR = os.path.join(DATA_DIR, "question_banks")
ERRORS_DIR = os.path.join(DATA_DIR, "error_books")
HISTORY_DIR = os.path.join(DATA_DIR, "history")

os.makedirs(BANKS_DIR, exist_ok=True)
os.makedirs(ERRORS_DIR, exist_ok=True)
os.makedirs(HISTORY_DIR, exist_ok=True)

# --- DeepSeek Client (per-request, no global key) ---
def get_client(api_key):
    return OpenAI(api_key=api_key, base_url="https://api.deepseek.com")

# --- Quiz sessions (in-memory) ---
sessions = {}

# ============================
#  Routes - Pages
# ============================

@app.route("/")
def index():
    return render_template("index.html")

# ============================
#  Routes - Parse & Upload
# ============================

@app.route("/api/parse", methods=["POST"])
def parse_question_bank():
    """Upload a file and use DeepSeek to parse it into structured questions."""
    if "file" not in request.files:
        return jsonify({"error": "请上传文件"}), 400

    file = request.files["file"]
    if file.filename == "":
        return jsonify({"error": "文件名为空"}), 400

    # Read file content based on extension
    ext = os.path.splitext(file.filename)[1].lower()
    if ext == ".docx":
        try:
            raw_text = extract_docx_text(file)
        except Exception as e:
            return jsonify({"error": f"Word 文档解析失败: {str(e)}"}), 400
    else:
        try:
            raw_text = file.read().decode("utf-8")
        except UnicodeDecodeError:
            try:
                file.seek(0)
                raw_text = file.read().decode("gbk")
            except Exception:
                return jsonify({"error": "无法读取文件编码，请使用 UTF-8 或 GBK 编码的文本文件"}), 400

    if len(raw_text.strip()) < 10:
        return jsonify({"error": "文件内容过短，请检查"}), 400

    # API key from request (each user provides their own)
    api_key = request.form.get("api_key", "").strip()
    if not api_key:
        return jsonify({"error": "请先设置 DeepSeek API Key", "need_api_key": True}), 401

    # Call DeepSeek to parse
    try:
        parsed = call_deepseek_parse(raw_text, api_key)
    except Exception as e:
        return jsonify({"error": f"AI 解析失败: {str(e)}"}), 500

    if not parsed.get("questions"):
        return jsonify({"error": "未能解析出题目，请检查题库格式"}), 400

    # Save question bank
    bank_id = uuid.uuid4().hex[:12]
    bank_name = request.form.get("name", "").strip()
    if not bank_name:
        bank_name = os.path.splitext(file.filename)[0] if file.filename else "未命名题库"

    bank = {
        "id": bank_id,
        "name": bank_name,
        "created_at": datetime.now().isoformat(),
        "total_questions": len(parsed["questions"]),
        "choice_count": sum(1 for q in parsed["questions"] if q["type"] == "choice"),
        "subjective_count": sum(1 for q in parsed["questions"] if q["type"] == "subjective"),
        "questions": parsed["questions"]
    }

    with open(os.path.join(BANKS_DIR, f"{bank_id}.json"), "w", encoding="utf-8") as f:
        json.dump(bank, f, ensure_ascii=False, indent=2)

    return jsonify({
        "success": True,
        "bank": {
            "id": bank["id"],
            "name": bank["name"],
            "created_at": bank["created_at"],
            "total_questions": bank["total_questions"],
            "choice_count": bank["choice_count"],
            "subjective_count": bank["subjective_count"]
        }
    })

# ============================
#  Routes - Question Banks
# ============================

@app.route("/api/banks", methods=["GET"])
def list_banks():
    """List all question banks."""
    banks = []
    for fname in os.listdir(BANKS_DIR):
        if fname.endswith(".json"):
            with open(os.path.join(BANKS_DIR, fname), "r", encoding="utf-8") as f:
                bank = json.load(f)
            banks.append({
                "id": bank["id"],
                "name": bank["name"],
                "created_at": bank["created_at"],
                "total_questions": bank["total_questions"],
                "choice_count": bank["choice_count"],
                "subjective_count": bank["subjective_count"]
            })
    banks.sort(key=lambda b: b["created_at"], reverse=True)
    return jsonify({"banks": banks})

@app.route("/api/banks/<bank_id>", methods=["GET"])
def get_bank(bank_id):
    """Get full question bank with questions."""
    path = os.path.join(BANKS_DIR, f"{bank_id}.json")
    if not os.path.exists(path):
        return jsonify({"error": "题库不存在"}), 404
    with open(path, "r", encoding="utf-8") as f:
        bank = json.load(f)
    return jsonify({"bank": bank})

@app.route("/api/banks/<bank_id>", methods=["DELETE"])
def delete_bank(bank_id):
    """Delete a question bank."""
    path = os.path.join(BANKS_DIR, f"{bank_id}.json")
    if not os.path.exists(path):
        return jsonify({"error": "题库不存在"}), 404
    os.remove(path)
    # Also clean up associated error books and history
    for fname in os.listdir(ERRORS_DIR):
        if fname.startswith(bank_id):
            os.remove(os.path.join(ERRORS_DIR, fname))
    hist_path = os.path.join(HISTORY_DIR, f"{bank_id}.json")
    if os.path.exists(hist_path):
        os.remove(hist_path)
    return jsonify({"success": True})

# ============================
#  Routes - Quiz
# ============================

@app.route("/api/quiz/start", methods=["POST"])
def start_quiz():
    """Start a quiz session."""
    data = request.get_json()
    bank_id = data.get("bank_id")
    mode = data.get("mode", "sequential")  # "sequential" or "random"
    source = data.get("source", "bank")     # "bank" or "error_book"
    error_book_id = data.get("error_book_id")

    if source == "bank":
        path = os.path.join(BANKS_DIR, f"{bank_id}.json")
        if not os.path.exists(path):
            return jsonify({"error": "题库不存在"}), 404
        with open(path, "r", encoding="utf-8") as f:
            bank = json.load(f)
        questions = bank["questions"]
    elif source == "error_book":
        path = os.path.join(ERRORS_DIR, f"{error_book_id}.json")
        if not os.path.exists(path):
            return jsonify({"error": "错题库不存在"}), 404
        with open(path, "r", encoding="utf-8") as f:
            error_bank = json.load(f)
        questions = error_bank["questions"]
    else:
        return jsonify({"error": "无效的来源"}), 400

    if not questions:
        return jsonify({"error": "题库为空"}), 400

    # Prepare question order
    indices = list(range(len(questions)))
    if mode == "random":
        random.shuffle(indices)

    # For choice questions in random mode, also shuffle options
    prepared = []
    for idx in indices:
        q = dict(questions[idx])  # shallow copy
        q["_original_index"] = idx
        if mode == "random" and q["type"] == "choice" and q.get("options"):
            # Shuffle options but remember the correct one
            options = list(q["options"])
            correct_option_text = options[ord(q["answer"].upper()) - ord("A")] if q["answer"] and len(q["answer"]) == 1 and q["answer"].upper() >= "A" and q["answer"].upper() <= chr(ord("A") + len(options) - 1) else None
            random.shuffle(options)
            # Find new answer letter
            if correct_option_text:
                new_idx = options.index(correct_option_text)
                q["answer"] = chr(ord("A") + new_idx)
            q["options"] = options
        prepared.append(q)

    session_id = uuid.uuid4().hex[:16]
    # For error_book source, use error_book_id as bank_id for tracking
    effective_bank_id = bank_id if source == "bank" else error_book_id
    sessions[session_id] = {
        "bank_id": effective_bank_id,
        "source": source,
        "mode": mode,
        "questions": prepared,
        "current_index": 0,
        "answers": [],
        "started_at": time.time(),
        "question_start_time": time.time()
    }

    return jsonify({
        "session_id": session_id,
        "total_questions": len(prepared),
        "first_question": format_question_for_client(prepared[0], 0, len(prepared))
    })

@app.route("/api/quiz/question/<session_id>/<int:index>", methods=["GET"])
def get_question(session_id, index):
    """Get a specific question in the session."""
    session = sessions.get(session_id)
    if not session:
        return jsonify({"error": "会话已过期"}), 404
    if index < 0 or index >= len(session["questions"]):
        return jsonify({"error": "题目序号无效"}), 400
    session["question_start_time"] = time.time()
    return jsonify(format_question_for_client(session["questions"][index], index, len(session["questions"])))

@app.route("/api/quiz/answer", methods=["POST"])
def submit_answer():
    """Submit an answer for the current question."""
    data = request.get_json()
    session_id = data.get("session_id")
    user_answer = data.get("answer", "").strip()

    session = sessions.get(session_id)
    if not session:
        return jsonify({"error": "会话已过期"}), 404

    idx = session["current_index"]
    if idx >= len(session["questions"]):
        return jsonify({"error": "已完成所有题目"}), 400

    question = session["questions"][idx]
    time_spent = round(time.time() - session["question_start_time"], 1)

    is_correct = False
    if question["type"] == "choice":
        is_correct = user_answer.upper() == question["answer"].upper()
    else:
        # Subjective: loose comparison (strip, case-insensitive)
        is_correct = user_answer.strip().lower() == question["answer"].strip().lower()

    session["answers"].append({
        "question_index": idx,
        "question": question["question"],
        "type": question["type"],
        "user_answer": user_answer,
        "correct_answer": question["answer"],
        "options": question.get("options", []),
        "is_correct": is_correct,
        "time_spent": time_spent
    })

    session["current_index"] += 1
    is_finished = session["current_index"] >= len(session["questions"])

    response_data = {
        "is_correct": is_correct,
        "correct_answer": question["answer"] if not is_correct else None,
        "is_finished": is_finished,
        "current_index": session["current_index"],
        "total": len(session["questions"])
    }

    return jsonify(response_data)

@app.route("/api/quiz/exit/<session_id>", methods=["POST"])
def exit_quiz(session_id):
    """Exit quiz mid-session and get partial results."""
    session = sessions.get(session_id)
    if not session:
        return jsonify({"error": "会话已过期"}), 404

    answers = session["answers"]
    idx = session["current_index"]
    # Mark remaining questions as unanswered
    remaining = len(session["questions"]) - idx
    for i in range(idx, len(session["questions"])):
        q = session["questions"][i]
        answers.append({
            "question_index": i,
            "question": q["question"],
            "type": q["type"],
            "user_answer": "(未作答)",
            "correct_answer": q["answer"],
            "options": q.get("options", []),
            "is_correct": False,
            "time_spent": 0
        })

    total = len(answers)
    correct = sum(1 for a in answers if a["is_correct"])
    wrong_real = sum(1 for a in answers if not a["is_correct"] and a["user_answer"] != "(未作答)")
    accuracy = round(correct / total * 100, 1) if total > 0 else 0
    total_time = round(time.time() - session["started_at"], 1)
    score = round(correct / total * 100) if total > 0 else 0

    # Save error book for real wrong answers only (exclude unanswered)
    wrong_questions = [a for a in answers if not a["is_correct"] and a["user_answer"] != "(未作答)"]
    error_book_id = save_to_error_book(session["bank_id"], wrong_questions, session["mode"])

    result = {
        "total": total,
        "correct": correct,
        "wrong": wrong_real,
        "unanswered": remaining,
        "accuracy": accuracy,
        "score": score,
        "total_time": total_time,
        "error_book_id": error_book_id,
        "details": [{
            "question": a["question"],
            "type": a["type"],
            "user_answer": a["user_answer"],
            "correct_answer": a["correct_answer"],
            "is_correct": a["is_correct"],
            "time_spent": a["time_spent"],
            "options": a.get("options", [])
        } for a in answers]
    }

    save_quiz_history(session["bank_id"], result, session["mode"])
    del sessions[session_id]
    return jsonify(result)

@app.route("/api/quiz/result/<session_id>", methods=["GET"])
def quiz_result(session_id):
    """Get quiz results."""
    session = sessions.get(session_id)
    if not session:
        return jsonify({"error": "会话已过期"}), 404

    answers = session["answers"]
    total = len(answers)
    correct = sum(1 for a in answers if a["is_correct"])
    wrong = total - correct
    accuracy = round(correct / total * 100, 1) if total > 0 else 0
    total_time = round(time.time() - session["started_at"], 1)
    score = round(correct / total * 100) if total > 0 else 0

    # Save error book (merge with existing for same bank)
    wrong_questions = [a for a in answers if not a["is_correct"]]
    error_book_id = save_to_error_book(session["bank_id"], wrong_questions, session["mode"])

    result = {
        "total": total,
        "correct": correct,
        "wrong": wrong,
        "accuracy": accuracy,
        "score": score,
        "total_time": total_time,
        "error_book_id": error_book_id,
        "details": [{
            "question": a["question"],
            "type": a["type"],
            "user_answer": a["user_answer"],
            "correct_answer": a["correct_answer"],
            "is_correct": a["is_correct"],
            "time_spent": a["time_spent"],
            "options": a.get("options", [])
        } for a in answers]
    }

    save_quiz_history(session["bank_id"], result, session["mode"])
    return jsonify(result)

@app.route("/api/banks/<bank_id>/history", methods=["GET"])
def get_bank_history(bank_id):
    """Get quiz history for a question bank."""
    hist_path = os.path.join(HISTORY_DIR, f"{bank_id}.json")
    if not os.path.exists(hist_path):
        return jsonify({"history": [], "summary": None})

    with open(hist_path, "r", encoding="utf-8") as f:
        history = json.load(f)

    if not history:
        return jsonify({"history": [], "summary": None})

    total_sessions = len(history)
    avg_accuracy = round(sum(h["accuracy"] for h in history) / total_sessions, 1)
    avg_score = round(sum(h["score"] for h in history) / total_sessions)
    total_time = round(sum(h["total_time"] for h in history), 1)
    best_accuracy = max(h["accuracy"] for h in history)
    best_score = max(h["score"] for h in history)

    summary = {
        "total_sessions": total_sessions,
        "avg_accuracy": avg_accuracy,
        "avg_score": avg_score,
        "best_accuracy": best_accuracy,
        "best_score": best_score,
        "total_time": total_time
    }

    return jsonify({"history": history, "summary": summary})


# ============================
#  Routes - Error Books
# ============================

@app.route("/api/errors", methods=["GET"])
def list_error_books():
    """List all error books."""
    error_books = []
    for fname in os.listdir(ERRORS_DIR):
        if fname.endswith(".json"):
            with open(os.path.join(ERRORS_DIR, fname), "r", encoding="utf-8") as f:
                eb = json.load(f)
            error_books.append({
                "id": eb["id"],
                "bank_name": eb.get("bank_name", ""),
                "created_at": eb.get("created_at", ""),
                "updated_at": eb.get("updated_at", ""),
                "total_wrong": eb["total_wrong"],
                "mode": eb.get("mode", "")
            })
    error_books.sort(key=lambda b: b.get("updated_at", b.get("created_at", "")), reverse=True)
    return jsonify({"error_books": error_books})

@app.route("/api/errors/<error_book_id>", methods=["DELETE"])
def delete_error_book(error_book_id):
    """Delete an error book."""
    path = os.path.join(ERRORS_DIR, f"{error_book_id}.json")
    if not os.path.exists(path):
        return jsonify({"error": "错题库不存在"}), 404
    os.remove(path)
    return jsonify({"success": True})

# ============================
#  Helpers
# ============================

def call_deepseek_parse(raw_text, api_key):
    """Use DeepSeek API to parse raw text into structured questions."""
    prompt = f"""你是一个题库解析助手。请分析以下文本，将其中的题目解析为结构化JSON。

规则：
1. 识别每道题是选择题(choice)还是主观题(subjective)
2. 选择题需要有 question（题目）、options（选项数组，如["A. 选项内容", "B. 选项内容"]）、answer（正确答案字母，如"A"）
3. 主观题需要有 question（题目）、answer（参考答案）
4. 题目编号（如"1."、"一、"）要去掉，只保留题目内容
5. 输出必须是合法的JSON，格式如下：
{{
  "questions": [
    {{"type": "choice", "question": "题目内容", "options": ["A. 选项A", "B. 选项B", "C. 选项C", "D. 选项D"], "answer": "A"}},
    {{"type": "subjective", "question": "题目内容", "answer": "参考答案"}}
  ]
}}

请直接输出JSON，不要包含任何其他文字。以下是题库内容：

{raw_text[:12000]}"""

    system_msg = "你是一个精准的题库解析器，只输出JSON格式结果。确保JSON完整且合法，所有字符串正确闭合。"

    for attempt in range(3):
        try:
            response = get_client(api_key).chat.completions.create(
                model="deepseek-chat",
                messages=[
                    {"role": "system", "content": system_msg},
                    {"role": "user", "content": prompt}
                ],
                temperature=0.1,
                max_tokens=16384
            )

            content = response.choices[0].message.content.strip()

            # Extract JSON from possible markdown code blocks
            if content.startswith("```"):
                lines = content.split("\n")
                if lines[0].startswith("```json"):
                    content = "\n".join(lines[1:]) if not lines[-1].strip().startswith("```") else "\n".join(lines[1:-1])
                else:
                    content = "\n".join(lines[1:]) if not lines[-1].strip().startswith("```") else "\n".join(lines[1:-1])

            # Try direct parse
            try:
                return json.loads(content)
            except json.JSONDecodeError:
                pass

            # Try to repair truncated JSON
            repaired = repair_truncated_json(content)
            if repaired:
                return repaired

            # If we got here, JSON is malformed; retry with stricter prompt
            if attempt < 2:
                system_msg = "你是一个精准的题库解析器。务必输出完整合法的JSON，确保所有括号和引号正确闭合，字符串中的换行和引号要正确转义。"
                continue
            else:
                raise ValueError(f"JSON 解析失败，AI 返回格式异常: {content[:200]}...")

        except json.JSONDecodeError as e:
            if attempt < 2:
                system_msg = "你是一个精准的题库解析器。务必输出完整合法的JSON，确保所有括号和引号正确闭合，字符串中的换行和引号要正确转义。"
                continue
            raise ValueError(f"JSON 解析失败: {str(e)}")
        except Exception as e:
            if attempt < 2:
                continue
            raise


def repair_truncated_json(content):
    """Try to repair truncated or slightly malformed JSON."""
    import re
    try:
        return json.loads(content)
    except json.JSONDecodeError as e:
        pass

    # Strategy 1: Try to close unclosed strings at the end
    content = content.rstrip()
    if content.endswith(","):
        content = content[:-1]

    # Count unclosed braces/brackets
    open_braces = content.count("{") - content.count("}")
    open_brackets = content.count("[") - content.count("]")

    # Check if last character suggests an unclosed string
    in_string = False
    for ch in content:
        if ch == '"' and (not content or content[-1] != "\\"):
            in_string = not in_string

    # Try appending missing closing chars
    if in_string:
        content += '"'

    content += "]" * open_brackets
    content += "}" * open_braces

    try:
        return json.loads(content)
    except json.JSONDecodeError:
        pass

    # Strategy 2: Try removing last incomplete item
    if "questions" in content:
        # Find last complete question object by looking for "}," or "}]"
        last_complete = None
        for m in re.finditer(r'\}\s*,', content):
            last_complete = m.end()
        if last_complete:
            truncated = content[:last_complete-1]  # remove trailing comma
            open_b = truncated.count("{") - truncated.count("}")
            open_br = truncated.count("[") - truncated.count("]")
            truncated += "]" * open_br + "}" * open_b
            try:
                return json.loads(truncated)
            except json.JSONDecodeError:
                pass

    return None



def save_quiz_history(bank_id, result, mode):
    """Save quiz result to history for a given bank."""
    hist_path = os.path.join(HISTORY_DIR, f"{bank_id}.json")
    history = []
    if os.path.exists(hist_path):
        with open(hist_path, "r", encoding="utf-8") as f:
            history = json.load(f)
    history.append({
        "timestamp": datetime.now().isoformat(),
        "mode": mode,
        "total": result["total"],
        "correct": result["correct"],
        "wrong": result["wrong"],
        "accuracy": result["accuracy"],
        "score": result["score"],
        "total_time": result["total_time"]
    })
    with open(hist_path, "w", encoding="utf-8") as f:
        json.dump(history, f, ensure_ascii=False, indent=2)


def save_to_error_book(bank_id, wrong_questions, mode=""):
    """Save wrong questions to error book, merging with existing one for same bank."""
    if not wrong_questions:
        return None

    err_path = os.path.join(ERRORS_DIR, f"{bank_id}.json")
    existing = {"questions": [], "created_at": datetime.now().isoformat()}

    if os.path.exists(err_path):
        with open(err_path, "r", encoding="utf-8") as f:
            existing = json.load(f)

    # Get bank name
    bank_name = ""
    bank_path = os.path.join(BANKS_DIR, f"{bank_id}.json")
    if os.path.exists(bank_path):
        with open(bank_path, "r", encoding="utf-8") as f:
            bank_name = json.load(f).get("name", "")

    # Merge: deduplicate by question text
    existing_texts = {q["question"] for q in existing["questions"]}
    for a in wrong_questions:
        if a["question"] not in existing_texts:
            existing["questions"].append({
                "question": a["question"],
                "type": a["type"],
                "options": a.get("options", []),
                "answer": a["correct_answer"],
                "user_answer": a.get("user_answer", "")
            })
            existing_texts.add(a["question"])

    error_book = {
        "id": bank_id,
        "bank_id": bank_id,
        "bank_name": bank_name,
        "created_at": existing.get("created_at", datetime.now().isoformat()),
        "updated_at": datetime.now().isoformat(),
        "mode": mode,
        "total_wrong": len(existing["questions"]),
        "questions": existing["questions"]
    }

    with open(err_path, "w", encoding="utf-8") as f:
        json.dump(error_book, f, ensure_ascii=False, indent=2)

    return bank_id

def format_question_for_client(question, index, total):
    """Format a question for the frontend, hiding the answer."""
    q = {
        "index": index,
        "total": total,
        "type": question["type"],
        "question": question["question"],
    }
    if question["type"] == "choice":
        q["options"] = question.get("options", [])
    return q

# ============================
#  Config page
# ============================

@app.route("/api/config", methods=["GET"])
def get_config():
    # API key is now per-user, stored client-side. Server just returns status.
    return jsonify({"status": "ok"})



def extract_docx_text(file):
    """Extract all text from a .docx Word document."""
    from io import BytesIO
    doc = Document(BytesIO(file.read()))
    paragraphs = []
    for para in doc.paragraphs:
        text = para.text.strip()
        if text:
            paragraphs.append(text)
    # Also extract text from tables
    for table in doc.tables:
        for row in table.rows:
            for cell in row.cells:
                text = cell.text.strip()
                if text:
                    paragraphs.append(text)
    return "\n".join(paragraphs)

if __name__ == "__main__":
    app.run(host="0.0.0.0", port=int(os.environ.get("PORT", 5000)), debug=False)
