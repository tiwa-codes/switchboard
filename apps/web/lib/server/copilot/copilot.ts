import { randomUUID } from "node:crypto";
import { TransitionError } from "@switchboard/queue";
import { toolsFor, ToolInputError, type Role, type ToolContext, type ToolDef } from "./tools";

type Json = Record<string, unknown>;

/** What happened when the copilot called a tool, shown in the chat. */
export interface Step {
  tool: string;
  input: Json;
  ok: boolean;
  /** A read's result, or a proposal waiting for confirmation, or an error. */
  outcome: "read" | "proposed" | "error";
  error?: string;
}

export interface Proposal {
  id: string;
  tool: string;
  input: Json;
  summary: string;
  conversationId: string;
  role: Role;
  createdAt: number;
}

export interface TurnResult {
  reply: string;
  engine: "claude" | "offline";
  steps: Step[];
  proposals: { id: string; summary: string }[];
  /** Set when the Claude engine failed and the offline planner answered instead. */
  notice?: string;
}

/** The result of one tool call, in the shape a planner hands back to a model. */
export interface ToolOutcome {
  content: string;
  isError: boolean;
}

export type Execute = (name: string, input: unknown) => Promise<ToolOutcome>;

/** A planner turns a message into tool calls and a reply. See claude.ts and offline.ts. */
export interface Planner {
  readonly engine: "claude" | "offline";
  turn(args: { conversation: Conversation; message: string; tools: ToolDef[]; role: Role; execute: Execute }): Promise<string>;
}

export interface Conversation {
  id: string;
  role: Role;
  /** Opaque, append-only history owned by the planner (Claude keeps API messages here). */
  history: unknown[];
  /** Things that happened since the last message, such as confirmed proposals. */
  notes: string[];
  touched: number;
}

const PROPOSAL_TTL_MS = 5 * 60_000;
const CONVERSATION_TTL_MS = 60 * 60_000;
const MAX_RESULT_CHARS = 6000;

/**
 * Runs copilot conversations. Holds proposals until the person confirms or
 * they expire, and is the only place a write tool can actually run.
 */
export class Copilot {
  private conversations = new Map<string, Conversation>();
  private proposals = new Map<string, Proposal>();

  constructor(
    /** Builds the tools' context for the desk the request comes from. */
    private readonly context: (desk?: { id: string; name: string }) => Promise<ToolContext>,
    private readonly planner: Planner,
    private readonly fallback?: Planner,
  ) {}

  async ask(conversationId: string, role: Role, message: string, desk?: { id: string; name: string }): Promise<TurnResult> {
    this.sweep();
    const conversation = this.conversation(conversationId, role);
    const steps: Step[] = [];
    const proposals: { id: string; summary: string }[] = [];
    const tools = toolsFor(role);
    const ctx = await this.context(desk);

    const execute: Execute = async (name, raw) => {
      const tool = tools.find((t) => t.name === name);
      const input = (raw && typeof raw === "object" ? raw : {}) as Json;
      if (!tool) {
        steps.push({ tool: name, input, ok: false, outcome: "error", error: "not allowed for this role" });
        return { content: `The ${name} tool is not available to a ${role}.`, isError: true };
      }
      let valid: Json;
      try {
        valid = tool.validate(raw);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        steps.push({ tool: name, input, ok: false, outcome: "error", error: msg });
        return { content: `Invalid input: ${msg}`, isError: true };
      }
      if (tool.kind === "write") {
        const proposal: Proposal = {
          id: randomUUID(),
          tool: name,
          input: valid,
          summary: tool.describe?.(valid) ?? name,
          conversationId,
          role,
          createdAt: Date.now(),
        };
        this.proposals.set(proposal.id, proposal);
        proposals.push({ id: proposal.id, summary: proposal.summary });
        steps.push({ tool: name, input: valid, ok: true, outcome: "proposed" });
        return {
          content: JSON.stringify({
            status: "awaiting_confirmation",
            proposal: proposal.summary,
            note: "Nothing has changed yet. The user sees a card and must press Confirm.",
          }),
          isError: false,
        };
      }
      try {
        const result = await tool.run(valid, ctx);
        steps.push({ tool: name, input: valid, ok: true, outcome: "read" });
        return { content: JSON.stringify(result).slice(0, MAX_RESULT_CHARS), isError: false };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        steps.push({ tool: name, input: valid, ok: false, outcome: "error", error: msg });
        return { content: msg, isError: true };
      }
    };

    try {
      const reply = await this.planner.turn({ conversation, message, tools, role, execute });
      conversation.notes = [];
      return { reply, engine: this.planner.engine, steps, proposals };
    } catch (err) {
      if (!this.fallback) throw err;
      console.error("[copilot] planner failed, using offline planner", err);
      const reply = await this.fallback.turn({ conversation, message, tools, role, execute });
      conversation.notes = [];
      return {
        reply,
        engine: this.fallback.engine,
        steps,
        proposals,
        notice: "Claude was unreachable, so the offline planner answered.",
      };
    }
  }

  /**
   * Run a proposal. Only the conversation that received it can confirm it,
   * the role must still allow the tool, and it runs at most once.
   */
  async confirm(
    proposalId: string,
    conversationId: string,
    role: Role,
    desk?: { id: string; name: string },
  ): Promise<{ summary: string; result: unknown }> {
    this.sweep();
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.conversationId !== conversationId) {
      throw new TransitionError("That proposal has expired or was already used.");
    }
    const tool = toolsFor(role).find((t) => t.name === proposal.tool);
    if (!tool || proposal.role !== role) throw new TransitionError("Your role no longer allows this action.");
    this.proposals.delete(proposalId);
    const conversation = this.conversations.get(conversationId);
    try {
      const result = await tool.run(proposal.input, await this.context(desk));
      conversation?.notes.push(`The user confirmed "${proposal.summary}". It succeeded: ${JSON.stringify(result)}`);
      return { summary: proposal.summary, result };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      conversation?.notes.push(`The user confirmed "${proposal.summary}", but it failed: ${msg}`);
      if (err instanceof ToolInputError) throw new TransitionError(msg);
      throw err;
    }
  }

  cancel(proposalId: string, conversationId: string): boolean {
    const proposal = this.proposals.get(proposalId);
    if (!proposal || proposal.conversationId !== conversationId) return false;
    this.proposals.delete(proposalId);
    this.conversations.get(conversationId)?.notes.push(`The user declined "${proposal.summary}". Do not propose it again unless asked.`);
    return true;
  }

  private conversation(id: string, role: Role): Conversation {
    const existing = this.conversations.get(id);
    // Switching role starts a fresh history: the old one was built with other tools.
    if (existing && existing.role === role) {
      existing.touched = Date.now();
      return existing;
    }
    const fresh: Conversation = { id, role, history: [], notes: [], touched: Date.now() };
    this.conversations.set(id, fresh);
    return fresh;
  }

  private sweep() {
    const now = Date.now();
    for (const [id, p] of this.proposals) if (now - p.createdAt > PROPOSAL_TTL_MS) this.proposals.delete(id);
    for (const [id, c] of this.conversations) if (now - c.touched > CONVERSATION_TTL_MS) this.conversations.delete(id);
  }
}
