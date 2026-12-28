// pi-research: protocol-driven, sourced research runs.
// The extension does scaffolding, state, and handoff; the researching itself is
// the agent following the injected protocol (browser capture, notes, index.json).
// Commands: /research <question> [--deep], /research-status, /research-save.
// "research why is X" in plain words starts a run too.
// Workspace: ~/research/<YYYY-MM-DD>-<slug>/ (plain data, no git).
// Active-run marker: ~/research/.active-run.json — pi-mnemos reads it for
// extractor gating + memory_save ref/conf enforcement during a run.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { dirname, join, resolve } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { readdir } from "node:fs/promises";
import {
  RESEARCH_ROOT,
  TIER_TARGETS,
  type ActiveRun,
  type Tier,
  activeRunExpired,
  clearActiveRun,
  corroboratedClaims,
  createWorkspace,
  expandTilde,
  gaugeTier,
  latestWorkspace,
  parseResearchTrigger,
  readActiveRun,
  readIndex,
  runIsLive,
  writeActiveRun,
} from "./workspace.ts";
import { buildFence, buildProtocolPrompt, buildVerifyPrompt } from "./protocol.ts";
import { checkClaims, loadCaptures } from "./verify.ts";

const EXT_DIR = dirname(fileURLToPath(import.meta.url));

// pi-mnemos lives beside this extension under ~/.pi/agent/extensions/, but
// import.meta.url can resolve through a symlink (~/code/pi-research), so the
// relative path misses. Try the canonical location first, then the relative one.
const MNEMOS_STORE_CANDIDATES = [
  join(homedir(), ".pi", "agent", "extensions", "pi-mnemos", "store.ts"),
  join(EXT_DIR, "..", "pi-mnemos", "store.ts"),
];

async function loadMnemosStore(): Promise<typeof import("../../pi-mnemos/store.ts") | null> {
  for (const p of MNEMOS_STORE_CANDIDATES) {
    try {
      return await import(p);
    } catch {
      // try the next candidate
    }
  }
  return null;
}

function currentSid(ctx: { sessionManager: { getSessionId(): string | undefined } }): string {
  try {
    return ctx.sessionManager.getSessionId() ?? "unknown";
  } catch {
    return "unknown";
  }
}

function isOurs(run: ActiveRun | null, sid: string): run is ActiveRun {
  return !!run && run.sid === sid && !activeRunExpired(run);
}

/** Why a new run can't start, or null when it can. This session's own run gives
 *  way once it has claims, since its report is written by then. */
async function blockedBy(run: ActiveRun | null, sid: string): Promise<string | null> {
  if (isOurs(run, sid)) {
    const res = await readIndex(run.workspace);
    if (res.ok && res.index.claims.length > 0) return null;
    return `This session's research run isn't finished, so no new one was started: ${run.workspace}\n/research-save ends it.`;
  }
  if (run && runIsLive(run)) {
    return `Another session has a research run going, so no new one was started: ${run.workspace}\nEnd it there with /research-save or by quitting that pi.`;
  }
  return null;
}

async function startRun(question: string, deep: boolean, sid: string): Promise<{ ws: string; tier: Tier; reason: string; message: string }> {
  const { tier, reason } = gaugeTier(question, { deep });
  const ws = await createWorkspace(question, tier, reason);
  await writeActiveRun({ sid, workspace: ws, started: new Date().toISOString() });
  const message = `Research run started: ${ws}\nTier: ${tier} (~${TIER_TARGETS[tier]} sources) — ${reason}`;
  return { ws, tier, reason, message };
}

/** Ends the run on this workspace if it's ours or its pi is gone. A run on
 *  another workspace is left alone. */
async function endRun(ws: string, sid: string): Promise<boolean> {
  const run = await readActiveRun();
  if (!run || resolve(run.workspace) !== resolve(ws)) return false;
  if (run.sid !== sid && runIsLive(run)) return false;
  return clearActiveRun();
}

export default function (pi: ExtensionAPI) {
  // Workspaces that were already sent back for quotes, so /research-save asks
  // once and the second time saves what checks out.
  const askedForQuotes = new Set<string>();

  // Per-turn injection fence during an active run (plan §7). Sections are
  // diffed against what the model already has, so setting the same text every
  // turn costs nothing after the first. When the run ends (marker cleared),
  // the section must be deleted explicitly or it would ride along stale.
  pi.on("before_agent_start", async (event, ctx) => {
    const sid = currentSid(ctx);
    try {
      const run = await readActiveRun();
      const trig = event.messageType === "user" ? parseResearchTrigger(event.prompt ?? "") : null;
      if (trig) {
        const blocked = await blockedBy(run, sid);
        if (blocked) {
          ctx.ui.notify(blocked, "warning");
        } else {
          const r = await startRun(trig.question, trig.deep, sid);
          ctx.ui.notify(r.message, "info");
          event.systemPromptOptions.sections["pi-research"] = buildFence(r.ws);
          return {
            message: {
              customType: "pi-research-autostart",
              content: buildProtocolPrompt({ question: trig.question, workspace: r.ws, tier: r.tier, tierReason: r.reason, extDir: EXT_DIR }),
              display: true,
            },
          };
        }
      }
      if (isOurs(run, sid)) event.systemPromptOptions.sections["pi-research"] = buildFence(run.workspace);
      else delete event.systemPromptOptions.sections["pi-research"];
    } catch (e) {
      // A problem here must never stop the prompt itself.
      ctx.ui.notify(`research: ${(e as Error).message}`, "error");
    }
  });

  // Run end: the marker goes with the session that owns it.
  pi.on("session_shutdown", async (_event, ctx) => {
    await clearActiveRun(currentSid(ctx)).catch(() => {});
  });

  pi.registerCommand("research", {
    description: "Start a sourced research run: /research <question> [--deep]",
    async handler(args, ctx) {
      try {
        const raw = (args ?? "").trim();
        const deep = /(^|\s)--deep(\s|$)/.test(raw);
        const question = raw
          .replace(/(^|\s)--deep(\s|$)/g, " ")
          .replace(/\s+/g, " ")
          .trim();
        if (!question) {
          ctx.ui.notify("usage: /research <question> [--deep]", "info");
          return;
        }
        const blocked = await blockedBy(await readActiveRun(), currentSid(ctx));
        if (blocked) {
          ctx.ui.notify(blocked, "info");
          return;
        }
        const r = await startRun(question, deep, currentSid(ctx));
        ctx.ui.notify(r.message, "info");
        await pi.sendUserMessage(buildProtocolPrompt({ question, workspace: r.ws, tier: r.tier, tierReason: r.reason, extDir: EXT_DIR }));
      } catch (e) {
        // Workspace creation, marker writes, or message send failed: surface it
        // instead of dying silently, and clear a half-written marker so the run
        // that never started doesn't block the next attempt.
        await clearActiveRun(currentSid(ctx)).catch(() => {});
        ctx.ui.notify(`research: failed to start run: ${(e as Error).message}`, "error");
      }
    },
  });

  pi.registerCommand("research-status", {
    description: "Show research run state: sources captured, claims triangulated, depth round",
    async handler(args, ctx) {
      const arg = expandTilde((args ?? "").trim());
      let ws: string | null = arg || null;
      const run = await readActiveRun();
      if (!ws) ws = run && !activeRunExpired(run) ? run.workspace : await latestWorkspace();
      if (!ws) {
        ctx.ui.notify(`no research workspace found under ${RESEARCH_ROOT}`, "info");
        return;
      }
      const res = await readIndex(ws);
      if (!res.ok) {
        ctx.ui.notify(`research-status: ${res.error}`, "error");
        return;
      }
      const idx = res.index;
      let notes = 0;
      try {
        notes = (await readdir(join(ws, "notes"))).filter((n) => n.endsWith(".md")).length;
      } catch {
        // notes/ missing: report 0
      }
      const byStatus = { single: 0, corroborated: 0, contested: 0 };
      for (const c of idx.claims) {
        if (c.status === "single" || c.status === "corroborated" || c.status === "contested") byStatus[c.status]++;
      }
      const unresolved = idx.claims.filter(
        (c) => Array.isArray(c.sources) && c.sources.some((id) => !idx.sources.some((s) => s.id === id)),
      ).length;
      const isActiveHere = !!run && run.workspace === ws && !activeRunExpired(run) && run.sid === currentSid(ctx);
      const lines = [
        `research: ${ws}`,
        `question: ${idx.question || "(none recorded)"}`,
        `tier: ${idx.tier} — ${idx.tierReason || "no reason recorded"} | depth rounds: ${idx.depthRounds}/3`,
        `sources captured: ${idx.sources.length} | notes written: ${notes}`,
        `claims: ${idx.claims.length} (corroborated ${byStatus.corroborated}, single ${byStatus.single}, contested ${byStatus.contested})`,
        unresolved ? `WARNING: ${unresolved} claim(s) cite source ids with no sources[] entry` : "",
        `contradictions logged: ${idx.contradictions.length}`,
        `active run: ${
          isActiveHere
            ? "yes (this session)"
            : run && run.workspace === ws
              ? !runIsLive(run)
                ? `no (stale marker from session ${run.sid.slice(0, 8)}, which is expired or gone)`
                : `yes (session ${run.sid.slice(0, 8)}, not this one)`
              : "no"
        }`,
      ].filter(Boolean);
      ctx.ui.notify(lines.join("\n"), "info");
    },
  });

  pi.registerCommand("research-save", {
    description: "Hand corroborated findings from a research run to pi-mnemos (with ref/conf provenance)",
    async handler(args, ctx) {
      const arg = expandTilde((args ?? "").trim());
      let ws: string | null = arg || null;
      const run = await readActiveRun();
      if (!ws && run && !activeRunExpired(run)) ws = run.workspace;
      if (!ws) ws = await latestWorkspace();
      if (!ws) {
        ctx.ui.notify("research-save: no research workspace found", "error");
        return;
      }
      const res = await readIndex(ws);
      if (!res.ok) {
        ctx.ui.notify(`research-save: ${res.error}`, "error");
        return;
      }
      const idx = res.index;
      const claims = corroboratedClaims(idx);
      if (claims.length === 0) {
        // Run end even with nothing to save: the marker must not stick.
        const clearedEmpty = await endRun(ws, currentSid(ctx));
        ctx.ui.notify(
          `research-save: no corroborated claims in ${ws} (need status "corroborated" with >=2 source ids)` +
            (clearedEmpty ? "\nRun marker cleared — run complete." : ""),
          "info",
        );
        return;
      }
      const mnemos = await loadMnemosStore();
      if (!mnemos) {
        ctx.ui.notify("research-save: pi-mnemos store.ts not found (expected under ~/.pi/agent/extensions/pi-mnemos/)", "error");
        return;
      }
      const sid = currentSid(ctx);
      const checks = checkClaims(claims, await loadCaptures(ws, idx));
      // Quotes are missing, so have the agent reread its sources before anything
      // goes into memory. The run stays open until the next /research-save.
      const key = resolve(ws);
      const unquoted = claims.filter((c) => !c.evidence?.length);
      if (unquoted.length > 0 && !askedForQuotes.has(key)) {
        askedForQuotes.add(key);
        ctx.ui.notify(
          `research-save: ${unquoted.length} of ${claims.length} corroborated claims have no quotes yet, so nothing was saved.\n` +
            "They're being checked against their sources. Run /research-save again after that.",
          "info",
        );
        // An older workspace gets the run's rules back while its pages are reread.
        if (!run || !runIsLive(run)) await writeActiveRun({ sid, workspace: ws, started: new Date().toISOString() });
        // Not a user message, or pi-mnemos would look for facts about Isaac in it.
        await pi.sendMessage(
          { customType: "pi-research-verify", content: buildVerifyPrompt({ workspace: ws, claims, extDir: EXT_DIR }), display: true },
          { triggerTurn: true, deliverAs: "followUp" },
        );
        return;
      }
      askedForQuotes.delete(key);
      const saved: string[] = [];
      const skipped: string[] = [];
      for (const { claim: c, ok, reason } of checks) {
        if (!ok) {
          skipped.push(`${c.id}: ${reason}`);
          continue;
        }
        const conf = c.confidence === "high" || c.confidence === "med" || c.confidence === "low" ? c.confidence : "med";
        try {
          const r = await mnemos.writeEntry({
            text: `[triangulated] ${c.text.trim()}`,
            kind: "finding",
            target: "memory",
            by: "agent",
            sessionId: sid,
            section: "Findings",
            ref: ws,
            conf,
          });
          saved.push(r.status === "duplicate" ? `${c.id}: duplicate, no-op (id=${r.id})` : `${c.id}: saved (id=${r.id}, conf=${conf})`);
        } catch (e) {
          skipped.push(`${c.id}: ${(e as Error).message}`);
        }
      }
      const cleared = await endRun(ws, sid);
      const lines = [
        `research-save: ${ws}`,
        ...saved.map((s) => `SAVED ${s}`),
        ...skipped.map((s) => `skipped ${s}`),
        cleared ? "Run marker cleared — run complete." : "No active run on this workspace.",
      ];
      ctx.ui.notify(lines.join("\n"), saved.length ? "info" : "warning");
    },
  });
}