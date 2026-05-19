const CHAT_API_KEY = "ark-9626b15d-ebad-4021-a5f7-fbe738aca939-a1b8d";
const IMAGE_API_KEY = "ark-f75fcb5f-67d8-4a9a-8cae-ea66486dd890-adaf8";

const CHAT_MODEL = "doubao-1-5-lite-32k-250115";
const IMAGE_MODEL = "doubao-seedream-5-0-260128";
const IMAGE_SIZE = "1920x1920";

const CONFIDENCE_LABELS = {
  low: "置信度：较低（信息不足，仅供参考）",
  medium: "置信度：中等（需结合面诊）",
  high: "置信度：较高（症状描述较完整）"
};

let session = {
  initialSymptom: "",
  triageResult: null
};

document
  .getElementById("analyzeBtn")
  .addEventListener("click", startConsultation);

document
  .getElementById("submitFollowupBtn")
  .addEventListener("click", () =>
    runFullAnalysis(false)
  );

document
  .getElementById("skipFollowupBtn")
  .addEventListener("click", () => {
    if (
      !confirm(
        "信息不足时结论可能偏差较大，确定跳过追问吗？"
      )
    ) {
      return;
    }
    runFullAnalysis(true);
  });

async function startConsultation() {
  const symptom =
    document.getElementById("symptomInput").value.trim();

  if (!symptom) {
    alert("请输入症状");
    return;
  }

  session = {
    initialSymptom: symptom,
    triageResult: null
  };

  hidePanels();
  setLoading(true, "AI 正在进行初步问诊评估...");

  try {
    const triage = await triageSymptoms(symptom);
    session.triageResult = triage;

    if (triage.status === "need_more_info") {
      renderConsultation(triage);
      return;
    }

    await runFullAnalysis(false, buildCaseFromTriage(symptom, triage));
  } catch (err) {
    handleError(err);
  } finally {
    setLoading(false);
  }
}

async function runFullAnalysis(skippedFollowup, caseTextOverride) {
  const caseText =
    caseTextOverride ||
    (skippedFollowup
      ? buildCaseTextSkipped()
      : buildCaseTextFromFollowup());

  if (!caseText.trim()) {
    alert("请至少回答一项补充问题，或填写更多症状描述");
    return;
  }

  hidePanels();
  setLoading(true, "AI 正在综合分析并生成解剖图（约 20–30 秒）...");

  try {
    const diagnosisResult =
      await diagnoseWithCase(caseText);

    console.log("诊断结果：", diagnosisResult);

    const imagePrompt =
      buildImagePrompt(diagnosisResult);

    const imageUrl =
      await generateMedicalImage(imagePrompt);

    renderResult(diagnosisResult, imageUrl);
  } catch (err) {
    handleError(err);
  } finally {
    setLoading(false);
  }
}

async function triageSymptoms(symptom) {
  const prompt = `
你是一名严谨的运动康复科医生，正在进行肩部症状的初诊分诊。

用户描述：
${symptom}

任务：判断现有信息是否足以做出相对可靠的肩部问题分析。

判定为 need_more_info 的情况（满足任一条即可）：
- 只有单个模糊词或极短描述（如仅「弹响」「疼」「不舒服」）
- 缺少患侧（左/右）
- 缺少关键症状维度：疼痛与否、诱发动作、病程、是否外伤
- 描述少于约 20 字且未覆盖上述至少 2 项

判定为 ready 的情况：
- 已包含患侧 + 主要症状 + 诱发/加重因素 + 病程中的至少 3 项
- 信息足够列出 2 个以上合理鉴别诊断

若 status 为 need_more_info：
- 不要给出最终疾病诊断名称
- 生成 4–6 个针对性追问（针对用户已提到的症状深入追问）
- 可列出初步怀疑方向（differentials），但须标注「待确认」

若 status 为 ready：
- 可给出初步评估摘要，但仍不要在 issue 字段写最终确诊

必须只输出严格 JSON，禁止 markdown，禁止额外文字。

JSON 格式：
{
  "status": "need_more_info 或 ready",
  "assessment_summary": "对现有信息的临床评估（2-4句）",
  "missing_info": ["缺失的关键信息1", "缺失的关键信息2"],
  "questions": [
    {
      "id": "q1",
      "question": "追问内容",
      "why": "该问题有助于鉴别什么（一句话）"
    }
  ],
  "preliminary_differentials": [
    {
      "name": "可能方向",
      "note": "为何怀疑，待什么信息确认"
    }
  ]
}

注意：questions 在 status 为 ready 时返回空数组 []。
`;

  return callChat(prompt, 0.2);
}

async function diagnoseWithCase(caseText) {
  const prompt = `
你是一名严谨的运动康复科医生。请根据以下完整问诊记录进行分析。

【问诊记录】
${caseText}

分析要求：
1. 禁止在信息明显不足时给出单一确诊结论；须给出鉴别诊断列表（至少 2 项，最多 4 项）
2. issue 字段写「最可能判断」，须带不确定性表述（如「较可能为…」「需排除…」），不要写绝对确诊
3. confidence：low / medium / high，与信息完整度一致
4. 若用户最初描述很模糊（如仅弹响），即使补充后仍不充分，confidence 不得为 high
5. reason 须说明：支持最可能判断的证据、不支持的其他方向、还缺什么检查可确认
6. advice 给出可执行的康复/就医建议（避免具体处方剂量）
7. 弹响 alone 常见鉴别：肩峰下撞击、肩袖问题、肱二头肌长头腱、肩关节不稳等，须结合用户答案分析

必须只输出严格 JSON，禁止 markdown，禁止额外文字。

JSON 格式：
{
  "issue": "最可能判断（含不确定性表述）",
  "confidence": "low 或 medium 或 high",
  "differentials": [
    {
      "name": "鉴别诊断名称",
      "likelihood": "高/中/低",
      "reason": "支持或不支持的理由"
    }
  ],
  "reason": "详细临床推理",
  "advice": "建议与注意事项",
  "structures": ["相关解剖结构1", "结构2"],
  "image_description": "医学插画描述（基于最可能判断）"
}
`;

  return callChat(prompt, 0.35);
}

function buildCaseFromTriage(symptom, triage) {
  const parts = [`【初始主诉】\n${symptom}`];

  if (triage.assessment_summary) {
    parts.push(`【初诊评估】\n${triage.assessment_summary}`);
  }

  if (triage.preliminary_differentials?.length) {
    const diffs = triage.preliminary_differentials
      .map((d) => `- ${d.name}：${d.note}`)
      .join("\n");
    parts.push(`【初步怀疑方向】\n${diffs}`);
  }

  parts.push("【说明】初诊信息已较完整，直接进入综合分析。");
  return parts.join("\n\n");
}

function buildCaseTextFromFollowup() {
  const answers = collectFollowupAnswers();
  if (!answers.length) {
    return "";
  }

  const triage = session.triageResult;
  const parts = [
    `【初始主诉】\n${session.initialSymptom}`
  ];

  if (triage?.assessment_summary) {
    parts.push(`【初诊评估】\n${triage.assessment_summary}`);
  }

  if (triage?.preliminary_differentials?.length) {
    const diffs = triage.preliminary_differentials
      .map((d) => `- ${d.name}：${d.note}`)
      .join("\n");
    parts.push(`【初诊怀疑方向】\n${diffs}`);
  }

  parts.push(
    `【补充回答】\n${answers
      .map((a) => `问：${a.question}\n答：${a.answer}`)
      .join("\n\n")}`
  );

  return parts.join("\n\n");
}

function buildCaseTextSkipped() {
  const triage = session.triageResult;
  const missing = triage?.missing_info?.join("、") || "多项关键信息";

  return [
    `【初始主诉】\n${session.initialSymptom}`,
    triage?.assessment_summary
      ? `【初诊评估】\n${triage.assessment_summary}`
      : "",
    `【说明】用户跳过了补充问诊。缺失：${missing}。请在分析中明确标注不确定性，confidence 应为 low 或 medium，不得为 high。`
  ]
    .filter(Boolean)
    .join("\n\n");
}

function collectFollowupAnswers() {
  const inputs = document.querySelectorAll(
    "[data-question-id]"
  );
  const answers = [];

  inputs.forEach((input) => {
    const answer = input.value.trim();
    if (!answer) {
      return;
    }
    answers.push({
      question: input.dataset.questionText,
      answer
    });
  });

  return answers;
}

function renderConsultation(triage) {
  document
    .getElementById("consultation")
    .classList.remove("hidden");

  document.getElementById("consultSummary").innerText =
    triage.assessment_summary || "";

  const container = document.getElementById(
    "consultQuestions"
  );
  container.innerHTML = "";

  const questions = triage.questions || [];

  questions.forEach((q, index) => {
    const block = document.createElement("div");
    block.className = "question-block";

    const label = document.createElement("label");
    label.htmlFor = q.id;
    label.innerHTML = `<strong>${index + 1}. ${escapeHtml(q.question)}</strong><span class="question-why">${escapeHtml(q.why || "")}</span>`;

    const input = document.createElement("textarea");
    input.id = q.id;
    input.dataset.questionId = q.id;
    input.dataset.questionText = q.question;
    input.rows = 2;
    input.placeholder = "请尽量具体描述…";

    block.appendChild(label);
    block.appendChild(input);
    container.appendChild(block);
  });

  if (triage.preliminary_differentials?.length) {
    const hint = document.createElement("div");
    hint.className = "card preliminary-card";
    hint.innerHTML =
      "<h4>目前怀疑方向（待您补充信息后确认）</h4>" +
      triage.preliminary_differentials
        .map(
          (d) =>
            `<p><strong>${escapeHtml(d.name)}</strong> — ${escapeHtml(d.note)}</p>`
        )
        .join("");
    container.insertBefore(hint, container.firstChild);
  }
}

function renderResult(result, imageUrl) {
  document
    .getElementById("result")
    .classList.remove("hidden");

  document.getElementById("diagnosis").innerText =
    result.issue || "—";

  const confidenceEl =
    document.getElementById("confidence");
  const level = result.confidence || "medium";
  confidenceEl.innerText =
    CONFIDENCE_LABELS[level] || CONFIDENCE_LABELS.medium;
  confidenceEl.className = `confidence-tag confidence-${level}`;

  const diffEl = document.getElementById("differentials");
  const diffs = result.differentials || [];

  if (diffs.length) {
    diffEl.innerHTML = diffs
      .map(
        (d) =>
          `<div class="diff-item"><strong>${escapeHtml(d.name)}</strong> <span class="likelihood">（可能性：${escapeHtml(d.likelihood)}）</span><p>${escapeHtml(d.reason)}</p></div>`
      )
      .join("");
  } else {
    diffEl.innerText = "暂无";
  }

  document.getElementById("reason").innerText =
    result.reason || "—";

  document.getElementById("advice").innerText =
    result.advice || "—";

  document.getElementById("medicalImage").src =
    imageUrl;
}

function buildImagePrompt(result) {
  return `
医学解剖插画，

肩关节结构展示，

疾病类型：
${result.issue}

重点结构：
${(result.structures || []).join("、")}

要求：

- 医学插画风格
- 专业运动康复风格
- 白色背景
- 半透明肩关节
- 红色高亮疼痛区域
- 清晰骨骼与肌肉结构
- 高清
- 真实人体解剖结构

额外描述：

${result.image_description}
`;
}

async function callChat(prompt, temperature) {
  const response = await fetch(
    "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${CHAT_API_KEY}`
      },
      body: JSON.stringify({
        model: CHAT_MODEL,
        messages: [{ role: "user", content: prompt }],
        temperature
      })
    }
  );

  const data = await response.json();
  console.log(data);

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
        `API 失败 (${response.status})`
    );
  }

  const content = data.choices?.[0]?.message?.content;
  if (!content) {
    throw new Error("API 未返回有效内容");
  }

  return parseJsonContent(content);
}

async function generateMedicalImage(prompt) {
  const response = await fetch(
    "https://ark.cn-beijing.volces.com/api/v3/images/generations",
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${IMAGE_API_KEY}`
      },
      body: JSON.stringify({
        model: IMAGE_MODEL,
        prompt,
        size: IMAGE_SIZE
      })
    }
  );

  const data = await response.json();
  console.log(data);

  if (!response.ok) {
    throw new Error(
      data?.error?.message ||
        `文生图 API 失败 (${response.status})`
    );
  }

  const imageUrl = data.data?.[0]?.url;
  if (!imageUrl) {
    throw new Error("文生图 API 未返回图片地址");
  }

  return imageUrl;
}

function parseJsonContent(text) {
  const trimmed = text.trim();
  const fenced = trimmed.match(
    /^```(?:json)?\s*([\s\S]*?)\s*```$/i
  );
  const jsonText = fenced ? fenced[1].trim() : trimmed;
  return JSON.parse(jsonText);
}

function hidePanels() {
  document
    .getElementById("consultation")
    .classList.add("hidden");
  document
    .getElementById("result")
    .classList.add("hidden");
}

function setLoading(show, text) {
  const loading = document.getElementById("loading");
  loading.classList.toggle("hidden", !show);
  if (text) {
    document.getElementById("loadingText").innerText =
      text;
  }
  document.getElementById("analyzeBtn").disabled = show;
  document.getElementById("submitFollowupBtn").disabled =
    show;
  document.getElementById("skipFollowupBtn").disabled =
    show;
}

function handleError(err) {
  console.error(err);
  const msg = err?.message || "未知错误，请查看控制台";
  alert(`发生错误：${msg}`);
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}
