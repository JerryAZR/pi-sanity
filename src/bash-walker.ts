/**
 * Bash AST walker - traverses unbash parse tree
 * Extracts commands and redirects for checking
 *
 * cd tracking: the walker threads a working-directory state through the
 * AST so relative paths can be resolved where they will actually land.
 * - Sequences (&&, ||, ;) and control-flow branches (if/while/for/case)
 *   are followed sequentially: a cd affects everything after it, even if
 *   a branch might not run (conservative over-approximation).
 * - Subshells, command/process substitutions, pipeline segments,
 *   background statements, function definitions, and coproc bodies are
 *   isolated: their cd never leaks out (real bash semantics).
 * - Untrackable cd (cd -, dynamic target like $VAR/$(...)) sets the state
 *   to null; commands then fall back to the base context cwd (previous
 *   behavior). A later absolute cd re-anchors tracking.
 */

import * as os from "node:os";
import { parse } from "unbash";
import type {
  Script,
  Node,
  Command,
  Statement,
  Pipeline,
  Redirect,
  Word,
  WordPart,
  AssignmentPrefix,
  CompoundList,
  Case,
  CaseItem,
  Select,
  Coproc,
  TestCommand,
  TestExpression,
  ArithmeticFor,
  ArithmeticCommand,
  ArithmeticExpression,
  CommandExpansionPart,
  ProcessSubstitutionPart,
  DoubleQuotedChild,
  AndOr,
  ParseError,
} from "unbash";
import { preprocessPath, DRIVE_ABS_RE, type PathContext } from "./path-utils.js";

export interface WalkResult {
  commands: FoundCommand[];
  errors?: ParseError[];
}

export interface FoundCommand {
  name?: string;
  /** All arguments in original order (static + dynamic). */
  args: string[];
  /** Indices of arguments that contain dynamic content (substitutions, expansions, etc.).
   * These are skipped during path checking but still count for positional indexing. */
  dynamicIndices: Set<number>;
  redirects: FoundRedirect[];
  /** Working directory in effect when this command runs: tracked through
   * cd, falls back to the walk context cwd when tracking is unavailable. */
  cwd: string;
}

export interface FoundRedirect {
  operator: string;
  target: string;
  isInput: boolean;
  isOutput: boolean;
}

export function walkBash(command: string, context?: PathContext): WalkResult {
  const ast = parse(command);
  const commands: FoundCommand[] = [];

  const baseCtx: PathContext = context ?? {
    cwd: process.cwd(),
    home: os.homedir(),
    tmpdir: os.tmpdir(),
  };

  /** Tracked working directory; null = untrackable (fallback to baseCtx.cwd). */
  let cwdState: string | null = baseCtx.cwd;

  /** Run a sub-walk with an isolated copy of the cwd state; changes inside
   * never leak out (subshells, substitutions, pipelines, background, ...). */
  function isolated(run: () => void): void {
    const saved = cwdState;
    cwdState = saved === null ? null : saved;
    try {
      run();
    } finally {
      cwdState = saved;
    }
  }

  /** cd flags per bash builtin: -L, -P, -e (and combinations). */
  const CD_FLAGS = /^-[LPe]+$/;

  /** A syntactically absolute target (POSIX root, ~, or Windows drive). */
  function isAbsoluteTarget(t: string): boolean {
    return t.startsWith("/") || t.startsWith("~") || DRIVE_ABS_RE.test(t);
  }

  /** Update the tracked cwd for a `cd` command that is about to run. */
  function applyCd(cmd: FoundCommand): void {
    // Find the target: first non-flag argument ("--" ends options).
    let target: string | undefined;
    let targetIdx = -1;
    let optsEnded = false;
    for (let i = 0; i < cmd.args.length; i++) {
      const a = cmd.args[i];
      if (!optsEnded) {
        if (a === "--") { optsEnded = true; continue; }
        if (CD_FLAGS.test(a)) continue;
      }
      target = a;
      targetIdx = i;
      break;
    }

    if (target === undefined) {
      cwdState = baseCtx.home; // bare `cd` goes home
      return;
    }
    if (target === "-") {
      cwdState = null; // OLDPWD is unknowable statically
      return;
    }
    if (cmd.dynamicIndices.has(targetIdx)) {
      cwdState = null; // dynamic target ($VAR, $(...))
      return;
    }
    if (cwdState === null && !isAbsoluteTarget(target)) {
      return; // relative target while untrackable: stay untrackable
    }
    const effective = cwdState ?? baseCtx.cwd;
    // Tracked cwd is kept in NATIVE form (canonicalize: false): it feeds
    // node:path resolution in the checker, not glob matching. The git-bash
    // /c/ input conversion still applies (win32) so both cd spellings work.
    cwdState = preprocessPath(target, { ...baseCtx, cwd: effective }, { canonicalize: false, expandEnvVars: false });
  }

  function walk(node: Node | Script | null): void {
    if (!node) return;

    switch (node.type) {
      case "Script": {
        for (const stmt of (node as Script).commands) {
          walk(stmt);
        }
        break;
      }

      case "Statement": {
        const stmt = node as Statement;
        const stmtRedirects = extractRedirects(stmt.redirects);
        if (stmtRedirects.length > 0) {
          commands.push({
            name: undefined,
            args: [],
            dynamicIndices: new Set(),
            redirects: stmtRedirects,
            cwd: cwdState ?? baseCtx.cwd,
          });
        }
        if (stmt.background) {
          // Background jobs run async in a subshell: cd cannot leak out.
          isolated(() => walk(stmt.command));
        } else {
          walk(stmt.command);
        }
        break;
      }

      case "AndOr": {
        // && and || are followed sequentially (by-design simplification):
        // a cd anywhere in the chain affects everything after it.
        for (const cmd of (node as AndOr).commands) {
          walk(cmd);
        }
        break;
      }

      case "Pipeline": {
        // Each pipeline segment runs in its own subshell in bash.
        for (const cmd of (node as Pipeline).commands) {
          isolated(() => walk(cmd));
        }
        break;
      }

      case "Command": {
        const cmd = node as Command;
        const cmdRedirects = extractRedirects(cmd.redirects);
        
        // Check if command name is entirely a dynamic substitution (e.g., $(echo rm) or `which rm`)
        // AND the command has no other parts (suffix, prefix, redirects)
        // In this case, we skip pushing the outer command since we can't determine its name
        const nameParts = cmd.name?.parts ?? [];
        const isEntirelyDynamicName = nameParts.length === 1 && 
          (nameParts[0].type === "CommandExpansion" || nameParts[0].type === "ProcessSubstitution");
        
        // Check if command has any other parts (suffix, prefix, redirects)
        const hasOtherParts = cmd.suffix.length > 0 || cmd.prefix.length > 0 || cmdRedirects.length > 0;
        
        // IMPORTANT: Walk inner commands BEFORE pushing the outer command
        // This ensures nested commands appear first in the results
        
        // Walk command name to extract any command substitutions (e.g., $(echo rm))
        if (cmd.name) {
          walkWord(cmd.name);
        }
        // Walk prefix assignments for command substitutions in values (e.g., VAR=$(cmd))
        for (const prefix of cmd.prefix) {
          walkAssignment(prefix);
        }
        // Walk suffix arguments for command substitutions (e.g., cat $(rm /secret))
        for (const word of cmd.suffix) {
          walkWord(word);
        }
        // Walk redirect targets for command substitutions (e.g., > $(echo file))
        for (const redirect of cmd.redirects) {
          if (redirect.target) {
            walkWord(redirect.target);
          }
          if (redirect.body) {
            walkWord(redirect.body);
          }
        }
        
        // Push the command AFTER extracting nested commands
        // Skip only if the command is ENTIRELY a dynamic substitution with no other parts
        // e.g., $(echo $(rm /)) - skip, but $(echo rm) file - keep.
        // Nameless commands are kept when they carry redirects (e.g. a bare
        // "> file"): the redirect target must be path-checked.
        const nameValue = wordValue(cmd.name);
        if ((nameValue || cmdRedirects.length > 0) && !(isEntirelyDynamicName && !hasOtherParts)) {
          const args: string[] = [];
          const dynamicIndices = new Set<number>();
          for (let i = 0; i < (cmd.suffix ?? []).length; i++) {
            const w = cmd.suffix[i];
            args.push(wordValue(w));
            if (isDynamicWord(w)) {
              dynamicIndices.add(i);
            }
          }
          const found: FoundCommand = {
            name: nameValue || undefined,
            args,
            dynamicIndices,
            redirects: cmdRedirects,
            cwd: cwdState ?? baseCtx.cwd,
          };
          commands.push(found);
          // Update the tracked cwd for everything after this cd.
          if (found.name === "cd") {
            applyCd(found);
          }
        }
        break;
      }

      case "Subshell": {
        // (...) runs in a subshell: cd inside never leaks out.
        const body = (node as { body: CompoundList }).body;
        if (body?.commands) {
          isolated(() => {
            for (const stmt of body.commands) {
              walk(stmt);
            }
          });
        }
        break;
      }

      case "BraceGroup": {
        // { ...; } runs in the current shell: state flows through.
        const body = (node as { body: CompoundList }).body;
        if (body?.commands) {
          for (const stmt of body.commands) {
            walk(stmt);
          }
        }
        break;
      }

      case "CompoundList": {
        const compound = node as CompoundList;
        for (const stmt of compound.commands) {
          walk(stmt);
        }
        break;
      }

      case "If": {
        const ifNode = node as { clause: CompoundList; then: CompoundList; else?: Node };
        for (const stmt of ifNode.clause.commands) walk(stmt);
        for (const stmt of ifNode.then.commands) walk(stmt);
        if (ifNode.else) walk(ifNode.else);
        break;
      }

      case "While": {
        const loopNode = node as { clause: CompoundList; body: CompoundList };
        for (const stmt of loopNode.clause.commands) walk(stmt);
        for (const stmt of loopNode.body.commands) walk(stmt);
        break;
      }

      case "For": {
        const forNode = node as { name: Word; wordlist: Word[]; body: CompoundList };
        // Walk the loop variable name (may contain expansions)
        walkWord(forNode.name);
        // Walk the wordlist (often contains command substitutions)
        for (const word of forNode.wordlist) {
          walkWord(word);
        }
        // Walk the body
        for (const stmt of forNode.body.commands) {
          walk(stmt);
        }
        break;
      }

      case "Case": {
        const caseNode = node as Case;
        // Walk the case word (may contain command substitutions)
        walkWord(caseNode.word);
        // Walk each case item
        for (const item of caseNode.items) {
          walkCaseItem(item);
        }
        break;
      }

      case "Select": {
        const selectNode = node as Select;
        // Walk the loop variable name
        walkWord(selectNode.name);
        // Walk the wordlist
        for (const word of selectNode.wordlist) {
          walkWord(word);
        }
        // Walk the body
        for (const stmt of selectNode.body.commands) {
          walk(stmt);
        }
        break;
      }

      case "Function": {
        const funcNode = node as { name: Word; body: Node; redirects: Redirect[] };
        // Walk the function name
        walkWord(funcNode.name);
        // Walk the body — a definition does not execute, so its cd cannot
        // leak into following commands. Isolated.
        isolated(() => walk(funcNode.body));
        // Walk redirects
        for (const redirect of funcNode.redirects) {
          if (redirect.target) {
            walkWord(redirect.target);
          }
          if (redirect.body) {
            walkWord(redirect.body);
          }
        }
        break;
      }

      case "Coproc": {
        const coprocNode = node as Coproc;
        // Walk the optional name
        if (coprocNode.name) {
          walkWord(coprocNode.name);
        }
        // Walk the body — coproc runs async in a subshell: isolated.
        isolated(() => walk(coprocNode.body));
        // Walk redirects
        for (const redirect of coprocNode.redirects) {
          if (redirect.target) {
            walkWord(redirect.target);
          }
          if (redirect.body) {
            walkWord(redirect.body);
          }
        }
        break;
      }

      case "TestCommand": {
        const testNode = node as TestCommand;
        walkTestExpression(testNode.expression);
        break;
      }

      case "ArithmeticFor": {
        const arithForNode = node as ArithmeticFor;
        // Walk the arithmetic expressions (may contain command substitutions)
        if (arithForNode.initialize) {
          walkArithmeticExpression(arithForNode.initialize);
        }
        if (arithForNode.test) {
          walkArithmeticExpression(arithForNode.test);
        }
        if (arithForNode.update) {
          walkArithmeticExpression(arithForNode.update);
        }
        // Walk the body
        for (const stmt of arithForNode.body.commands) {
          walk(stmt);
        }
        break;
      }

      case "ArithmeticCommand": {
        const arithCmdNode = node as ArithmeticCommand;
        if (arithCmdNode.expression) {
          walkArithmeticExpression(arithCmdNode.expression);
        }
        break;
      }

      default:
        break;
    }
  }

  /**
   * Walk a Word to extract command substitutions and process substitutions
   * from its parts.
   */
  function walkWord(word: Word | undefined): void {
    if (!word?.parts) return;
    for (const part of word.parts) {
      walkWordPart(part);
    }
  }

  /**
   * Walk a WordPart to extract nested commands.
   */
  function walkWordPart(part: WordPart): void {
    switch (part.type) {
      case "DoubleQuoted":
      case "LocaleString": {
        // Recursively walk parts inside double quotes
        // Note: DoubleQuotedChild only includes CommandExpansion, not ProcessSubstitution
        for (const child of part.parts) {
          if (child.type === "CommandExpansion") {
            walkCommandOrProcessSubstitution(child);
          } else if (child.type === "ParameterExpansion") {
            walkParameterExpansion(child);
          } else if (child.type === "ArithmeticExpansion") {
            walkArithmeticExpansion(child);
          }
          // LiteralPart and SimpleExpansionPart have no nested commands
        }
        break;
      }

      case "CommandExpansion":
      case "ProcessSubstitution": {
        walkCommandOrProcessSubstitution(part);
        break;
      }

      case "ParameterExpansion": {
        walkParameterExpansion(part);
        break;
      }

      case "ArithmeticExpansion": {
        walkArithmeticExpansion(part);
        break;
      }

      // LiteralPart, SingleQuotedPart, AnsiCQuotedPart, SimpleExpansionPart,
      // ExtendedGlobPart, BraceExpansionPart - no nested commands
      default:
        break;
    }
  }

  /**
   * Walk a CommandExpansion or ProcessSubstitution to extract inner commands.
   */
  function walkCommandOrProcessSubstitution(part: CommandExpansionPart | ProcessSubstitutionPart): void {
    if (part.script) {
      // Command/process substitutions run in a subshell context: isolated.
      isolated(() => {
        for (const stmt of part.script!.commands) {
          walk(stmt);
        }
      });
    }
  }

  /**
   * Walk a ParameterExpansion to extract commands from operand, slice, or replace.
   */
  function walkParameterExpansion(part: Extract<WordPart, { type: "ParameterExpansion" }>): void {
    // ${VAR:-$(cmd)} - operand contains the default value word
    if (part.operand) {
      walkWord(part.operand);
    }
    // ${VAR:offset:length} - slice may contain command substitutions
    if (part.slice) {
      walkWord(part.slice.offset);
      if (part.slice.length) {
        walkWord(part.slice.length);
      }
    }
    // ${VAR/pattern/replacement} - replace may contain command substitutions
    if (part.replace) {
      walkWord(part.replace.pattern);
      walkWord(part.replace.replacement);
    }
  }

  /**
   * Walk an ArithmeticExpansion to extract commands from expressions.
   */
  function walkArithmeticExpansion(part: Extract<WordPart, { type: "ArithmeticExpansion" }>): void {
    if (part.expression) {
      walkArithmeticExpression(part.expression);
    }
  }

  /**
   * Walk an AssignmentPrefix to extract commands from values.
   */
  function walkAssignment(assignment: AssignmentPrefix): void {
    // Scalar assignment: VAR=$(cmd)
    if (assignment.value) {
      walkWord(assignment.value);
    }
    // Array assignment: ARR=($(cmd1) $(cmd2))
    if (assignment.array) {
      for (const word of assignment.array) {
        walkWord(word);
      }
    }
  }

  /**
   * Walk a CaseItem to extract commands from pattern and body.
   */
  function walkCaseItem(item: CaseItem): void {
    // Patterns can contain command substitutions: case $(cmd) in ...
    for (const pattern of item.pattern) {
      walkWord(pattern);
    }
    // Body is a CompoundList
    for (const stmt of item.body.commands) {
      walk(stmt);
    }
  }

  /**
   * Walk a TestExpression to extract commands from operands.
   */
  function walkTestExpression(expr: TestExpression | undefined): void {
    if (!expr) return;

    switch (expr.type) {
      case "TestUnary": {
        // [[ -f $(cmd) ]]
        walkWord(expr.operand);
        break;
      }

      case "TestBinary": {
        // [[ $(cmd1) == $(cmd2) ]]
        walkWord(expr.left);
        walkWord(expr.right);
        break;
      }

      case "TestLogical": {
        walkTestExpression(expr.left);
        walkTestExpression(expr.right);
        break;
      }

      case "TestNot": {
        walkTestExpression(expr.operand);
        break;
      }

      case "TestGroup": {
        walkTestExpression(expr.expression);
        break;
      }
    }
  }

  /**
   * Walk an ArithmeticExpression to extract commands from nested expansions.
   */
  function walkArithmeticExpression(expr: ArithmeticExpression | undefined): void {
    if (!expr) return;

    switch (expr.type) {
      case "ArithmeticBinary": {
        walkArithmeticExpression(expr.left);
        walkArithmeticExpression(expr.right);
        break;
      }

      case "ArithmeticUnary": {
        walkArithmeticExpression(expr.operand);
        break;
      }

      case "ArithmeticTernary": {
        walkArithmeticExpression(expr.test);
        walkArithmeticExpression(expr.consequent);
        walkArithmeticExpression(expr.alternate);
        break;
      }

      case "ArithmeticGroup": {
        walkArithmeticExpression(expr.expression);
        break;
      }

      case "ArithmeticWord": {
        // Terminal - no nested commands (just variable names or numbers)
        break;
      }
    }
  }

  walk(ast);
  return { commands, errors: ast.errors };
}

/**
 * Check if a Word contains dynamic content that cannot be statically evaluated.
 * Dynamic words include: command substitutions $(...), process substitutions <(...),
 * parameter expansions $VAR/${...}, arithmetic expansions $((...)),
 * brace expansions {a,b}, and extended globs.
 */
function isDynamicWord(word: Word): boolean {
  if (!word.parts || word.parts.length === 0) return false;
  return word.parts.some((part) => {
    switch (part.type) {
      case "CommandExpansion":
      case "ProcessSubstitution":
      case "SimpleExpansion":
      case "ParameterExpansion":
      case "ArithmeticExpansion":
      case "BraceExpansion":
      case "ExtendedGlob":
        return true;
      default:
        return false;
    }
  });
}

/**
 * Compute a word's value with bash quoting semantics: quotes are syntax,
 * not content. Literal / single-quoted / ANSI-C parts contribute their
 * clean value; double-quoted / locale parts recurse into their children
 * (splicing, e.g. pre"fix"post -> prefixpost); dynamic parts (expansions,
 * substitutions, globs) contribute their raw text — the word is still
 * flagged dynamic via its parts, so downstream skipping is unaffected.
 */
function partValue(part: WordPart | DoubleQuotedChild): string {
  switch (part.type) {
    case "Literal":
    case "SingleQuoted":
    case "AnsiCQuoted":
      return part.value;
    default:
      return part.text;
  }
}

function wordValue(word: Word | undefined): string {
  if (!word) return "";
  if (!word.parts || word.parts.length === 0) return word.text;
  let out = "";
  for (const part of word.parts) {
    if (part.type === "DoubleQuoted" || part.type === "LocaleString") {
      for (const child of part.parts) {
        out += partValue(child);
      }
    } else {
      out += partValue(part);
    }
  }
  return out;
}

/**
 * True when a `>&` target names a file descriptor (dup or close), not a file.
 * `2>&1` duplicates fd 1; `2>&-` closes fd 2. Only `>& <word>` with a
 * non-fd word is the (legacy) stdout+stderr-to-file redirect.
 */
function isFdDupTarget(target: string): boolean {
  return target === "-" || /^\d+$/.test(target);
}

function extractRedirects(redirects: Redirect[] | undefined): FoundRedirect[] {
  if (!redirects) return [];

  return redirects.map((r) => {
    const op = r.operator;
    const target = r.target ? wordValue(r.target) : "";
    return {
      operator: op,
      target,
      isInput: op === "<" || op === "<<" || op === "<<<",
      isOutput:
        op === ">" || op === ">>" || op === "&>" || op === "&>>" || op === ">|" ||
        (op === ">&" && !isFdDupTarget(target)),
    };
  });
}

// @ts-ignore - import.meta.main not in types
if (import.meta.main) {
  const testCommands = [
    "rm -rf ~",
    "cat file.txt | grep pattern > output.txt",
    "> output.txt",
    "(cd /tmp && rm file)",
    "echo $(rm -rf /)",
    "cat <(rm -rf /)",
  ];

  for (const cmd of testCommands) {
    console.log("\n" + "=".repeat(50));
    console.log("Command:", cmd);
    const result = walkBash(cmd);
    console.log("Found:", JSON.stringify(result.commands, null, 2));
  }
}