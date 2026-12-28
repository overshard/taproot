// pi-research: protocol-driven, sourced research runs.
// The extension does scaffolding, state, and handoff; the researching itself is
// the agent following the injected protocol (browser capture, notes, index.json).
// Commands: /research <question> [--deep], /research-status, /research-save.
// Workspace: ~/research/<YYYY-MM-DD>-<slug>/ (plain data, no git).
// Active-run marker: ~/research/.active-run.json — pi-mnemos reads it for
// extractor gating + memory_save ref/conf enforcement during a run.
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { readFile, readdir } from "node:fs/promises";
import {
  RESEARCH_ROOT,
  type RunIndex,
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
  writeActiveRun,
} from "./workspace.ts";
import { buildFence, buildProtocolPrompt } from "./protocol.ts";
import { findDuplicateOrigins, stripCaptureHeader } from "./dedup.ts";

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

/** Source id -> capture text, for the mechanical independence check. Tolerates
 *  stale file paths in index.json by falling back to the NNN- prefix. */
async function loadSourceTexts(ws: string, index: RunIndex): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  let srcNames: string[] = [];
  try {
    srcNames = await readdir(join(ws, "sources"));
  } catch {
    return out;
  }
  for (const s of index.sources) {
    try {
      out.set(s.id, await readFile(join(ws, s.file), "utf8"));
      continue;
    } catch {
      // fall through to prefix lookup
    }
    const prefix = String(s.id).padStart(3, "0") + "-";
    const found = srcNames.find((n) => n.startsWith(prefix) && n.endsWith(".md"));
    if (found) {
      try {
        out.set(s.id, await readFile(join(ws, "sources", found), "utf8"));
      } catch {
        // unreadable: source counts as missing
      }
    }
  }
  return out;
}

export default function (pi: ExtensionAPI) {
  // Per-turn injection fence during an active run (plan §7). Sections are
  // diffed against what the model already has, so setting the same text every
  // turn costs nothing after the first. When the run ends (marker cleared),
  // the section must be deleted explicitly or it would ride along stale.
  // Also auto-starts runs from plain prose ("research why is X ...") so the
  // /research command doesn't have to be typed.
  pi.on("before_agent_start", async (event, ctx) => {
    try {
      const sid = currentSid(ctx);
      const run = await readActiveRun();
      const ours = !!run && run.sid === sid && !activeRunExpired(run);

      if (!ours && event.messageType === "user") {
        // Another live run (possibly another session) blocks a new one, same
        // as /research does; expired markers are stale and may be replaced.
        const blocked = !!run && !activeRunExpired(run);
        const trig = blocked ? null : parseResearchTrigger(event.prompt ?? "");
        if (trig) {
          const { tier, reason } = gaugeTier(trig.question, { deep: trig.deep });
          const ws = await createWorkspace(trig.question, tier, reason);
          await writeActiveRun({ sid, workspace: ws, started: new Date().toISOString() });
          ctx.ui.notify(
            `Auto-started research run: ${ws}\nTier: ${tier} (~${tier === "quick" ? 4 : tier === "standard" ? 10 : 15} sources) — ${reason}\nFinish with /research-save.`,
            "info",
          );
          event.systemPromptOptions.sections["pi-research"] = buildFence(ws);
          return {
            message: {
              customType: "pi-research-autostart",
              content: buildProtocolPrompt({ question: trig.question, workspace: ws, tier, tierReason: reason, extDir: EXT_DIR }),
              display: true,
            },
          };
        }
      }

      if (!ours) {
        delete event.systemPromptOptions.sections["pi-research"];
        return;
      }
      event.systemPromptOptions.sections["pi-research"] = buildFence(run!.workspace);
    } catch {
      // fences never block the run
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
        const existing = await readActiveRun();
        if (existing && !activeRunExpired(existing)) {
          ctx.ui.notify(
            `A research run is already active: ${existing.workspace}\n` +
              `Finish it with /research-save (or wait out the 24h marker expiry to start a new one).`,
            "info",
          );
          return;
        }
        const { tier, reason } = gaugeTier(question, { deep });
        const ws = await createWorkspace(question, tier, reason);
        await writeActiveRun({ sid: currentSid(ctx), workspace: ws, started: new Date().toISOString() });
        ctx.ui.notify(
          `Research run started: ${ws}\nTier: ${tier} (~${tier === "quick" ? 4 : tier === "standard" ? 10 : 15} sources) — ${reason}`,
          "info",
        );
        await pi.sendUserMessage(buildProtocolPrompt({ question, workspace: ws, tier, tierReason: reason, extDir: EXT_DIR }));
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
              ? activeRunExpired(run)
                ? `no (stale marker from session ${run.sid.slice(0, 8)}, expired)`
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
        const clearedEmpty = await clearActiveRun(currentSid(ctx));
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
      // Mechanical independence: group captured sources by shingle origin;
      // a claim needs >=2 sources in >=2 distinct origin groups.
      const sourceTexts = await loadSourceTexts(ws, idx);
      const dupes = findDuplicateOrigins(
        [...sourceTexts.entries()].map(([id, text]) => ({ name: String(id), text: stripCaptureHeader(text) })),
      );
      const originOf = new Map<string, number>();
      dupes.groups.forEach((g, gi) => g.files.forEach((f) => originOf.set(f, gi)));
      const sid = currentSid(ctx);
      const saved: string[] = [];
      const skipped: string[] = [];
      for (const c of claims) {
        const present = c.sources.filter((id) => sourceTexts.has(id));
        if (present.length < 2) {
          skipped.push(`${c.id}: only ${present.length}/${c.sources.length} cited sources have capture files`);
          continue;
        }
        const origins = new Set(present.map((id) => originOf.get(String(id)) ?? `solo-${id}`));
        if (origins.size < 2) {
          skipped.push(`${c.id}: all ${present.length} cited sources are one origin (circular citation)`);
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
      // Run end: clear this session's marker (plan §6.2: removed at run end).
      const cleared = await clearActiveRun(sid);
      const lines = [
        `research-save: ${ws}`,
        ...saved.map((s) => `SAVED ${s}`),
        ...skipped.map((s) => `skipped ${s}`),
        cleared ? "Run marker cleared — run complete." : "No active marker for this session (already ended).",
      ];
      ctx.ui.notify(lines.join("\n"), saved.length ? "info" : "warning");
    },
  });
}