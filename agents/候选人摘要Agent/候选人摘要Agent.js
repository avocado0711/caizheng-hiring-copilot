"use strict";

const { safeFileName } = require("../shared");

const metadata = Object.freeze({
  id: "summary",
  name: "候选人摘要 Agent",
  role: "只基于已审计证据生成客观摘要。",
  goal: "在不新增事实的前提下，为 HR 生成可快速阅读的证据摘要。",
  dependencies: ["criteria", "profile", "evidence", "audit"],
  produces: "summary",
  tools: ["llm.json"],
  maxAttempts: 2,
  timeoutMs: 120_000,
});

const SYSTEM_PROMPT = `你是“候选人摘要 Agent”。只根据已校验的结构化信息和工作证据撰写客观摘要。
输出 JSON：{"summary":"不超过180字"}
要求：
1. 不添加输入中没有的事实，不写主观赞美，不推断敏感属性。
2. 不使用姓名、联系方式、年龄、性别、婚育、民族、籍贯或住址。
3. 优先说明相关经历、技能和可核验成果；信息不足时明确说明。
4. 不重新判断等级，不修改已有证据。`;

function selectVerifiedEvidence(evidence) {
  return (Array.isArray(evidence?.criteria) ? evidence.criteria : [])
    .filter((criterion) => criterion.verification === "verified")
    .map((criterion) => ({
      criterionId: criterion.criterionId,
      level: criterion.level,
      confidence: criterion.confidence,
      evidenceQuotes: (criterion.evidence || []).map((item) => item.quote),
      reasoning: criterion.reasoning,
    }));
}

async function shouldRun({ artifacts }) {
  return selectVerifiedEvidence(artifacts.read("evidence")).some((item) => item.level !== "none");
}

function selectInput(input = {}) {
  const candidate = input.candidate || {};
  return {
    candidate: {
      fileName: candidate.fileName,
      profile: { name: candidate.profile?.name || "" },
    },
  };
}

async function run({ input, blackboard, callTool, note, attempt, maxAttempts }) {
  const candidate = input.candidate || {};
  const profile = blackboard.read("profile")?.profile || {};
  const verifiedEvidence = selectVerifiedEvidence(blackboard.read("evidence"))
    .filter((item) => item.level !== "none");
  try {
    note("只读取已核验证据生成摘要");
    let result = await callTool("llm.json", {
      system: SYSTEM_PROMPT,
      user: JSON.stringify({
        fileName: safeFileName(candidate.fileName, candidate.profile?.name),
        profile,
        verifiedEvidence,
      }),
      maxTokens: 900,
    });
    if (!String(result.data?.summary || "").trim()) {
      note("首次摘要为空，执行一次修复");
      result = await callTool("llm.json", {
        system: SYSTEM_PROMPT,
        user: JSON.stringify({
          fileName: safeFileName(candidate.fileName, candidate.profile?.name),
          profile,
          verifiedEvidence,
          repairInstruction: "上次输出缺少 summary 字段，请只返回符合契约的 JSON。",
        }),
        maxTokens: 900,
      });
    }
    if (!String(result.data?.summary || "").trim()) throw new Error("模型未返回可用摘要");
    return {
      status: "completed",
      artifact: {
        summary: String(result.data.summary).slice(0, 500),
        model: result.model,
        usage: result.usage,
        source: "llm",
      },
    };
  } catch (error) {
    if (attempt < maxAttempts) throw error;
    return {
      status: "fallback",
      artifact: {
        summary: "",
        model: null,
        usage: null,
        source: "rules",
        error: String(error.message || error).slice(0, 300),
      },
      error,
    };
  }
}

async function fallback() {
  return {
    summary: "",
    model: null,
    usage: null,
    source: "rules",
  };
}

module.exports = {
  metadata,
  run,
  fallback,
  shouldRun,
  selectInput,
  selectVerifiedEvidence,
};
