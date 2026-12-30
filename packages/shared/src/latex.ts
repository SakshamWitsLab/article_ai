/**
 * Best-effort conversion of LaTeX math into Unicode text.
 *
 * Medium has no native math support and no inline images. Display formulas are
 * transferred as images; inline formulas have to survive as plain Unicode text.
 * This converter covers the notation people commonly use inside a sentence.
 * When it meets something it cannot represent faithfully, `converted` is false
 * so the preflight can warn the author before transfer.
 */

const SYMBOLS: Record<string, string> = {
  // Greek
  alpha: 'α', beta: 'β', gamma: 'γ', delta: 'δ', epsilon: 'ε', varepsilon: 'ε',
  zeta: 'ζ', eta: 'η', theta: 'θ', vartheta: 'ϑ', iota: 'ι', kappa: 'κ',
  lambda: 'λ', mu: 'μ', nu: 'ν', xi: 'ξ', omicron: 'ο', pi: 'π', varpi: 'ϖ',
  rho: 'ρ', sigma: 'σ', varsigma: 'ς', tau: 'τ', upsilon: 'υ', phi: 'φ',
  varphi: 'φ', chi: 'χ', psi: 'ψ', omega: 'ω',
  Gamma: 'Γ', Delta: 'Δ', Theta: 'Θ', Lambda: 'Λ', Xi: 'Ξ', Pi: 'Π',
  Sigma: 'Σ', Upsilon: 'Υ', Phi: 'Φ', Psi: 'Ψ', Omega: 'Ω',
  // Operators and relations
  times: '×', cdot: '·', div: '÷', pm: '±', mp: '∓', ast: '∗', star: '⋆',
  le: '≤', leq: '≤', ge: '≥', geq: '≥', ne: '≠', neq: '≠', approx: '≈',
  equiv: '≡', sim: '∼', simeq: '≃', cong: '≅', propto: '∝', ll: '≪', gg: '≫',
  in: '∈', notin: '∉', ni: '∋', subset: '⊂', subseteq: '⊆', supset: '⊃',
  supseteq: '⊇', cup: '∪', cap: '∩', emptyset: '∅', varnothing: '∅',
  forall: '∀', exists: '∃', nexists: '∄', neg: '¬', land: '∧', lor: '∨',
  therefore: '∴', because: '∵',
  // Arrows
  to: '→', rightarrow: '→', leftarrow: '←', gets: '←', leftrightarrow: '↔',
  Rightarrow: '⇒', Leftarrow: '⇐', Leftrightarrow: '⇔', mapsto: '↦',
  implies: '⟹', iff: '⟺', uparrow: '↑', downarrow: '↓',
  // Big operators and calculus
  sum: '∑', prod: '∏', coprod: '∐', int: '∫', iint: '∬', iiint: '∭',
  oint: '∮', partial: '∂', nabla: '∇', infty: '∞', ell: 'ℓ', hbar: 'ℏ',
  // Misc
  ldots: '…', cdots: '⋯', dots: '…', vdots: '⋮', ddots: '⋱',
  angle: '∠', perp: '⊥', parallel: '∥', triangle: '△', square: '□',
  circ: '∘', bullet: '∙', prime: '′', degree: '°',
  langle: '⟨', rangle: '⟩', lceil: '⌈', rceil: '⌉', lfloor: '⌊', rfloor: '⌋',
  lbrace: '{', rbrace: '}', vert: '|', Vert: '‖', mid: '|',
  quad: ' ', qquad: '  ', enspace: ' ', thinspace: ' ',
  // Escaped characters
  '{': '{', '}': '}', '%': '%', '$': '$', '#': '#', '&': '&', '_': '_',
  // Named functions
  sin: 'sin', cos: 'cos', tan: 'tan', cot: 'cot', sec: 'sec', csc: 'csc',
  arcsin: 'arcsin', arccos: 'arccos', arctan: 'arctan', sinh: 'sinh',
  cosh: 'cosh', tanh: 'tanh', log: 'log', ln: 'ln', lg: 'lg', exp: 'exp',
  lim: 'lim', max: 'max', min: 'min', sup: 'sup', inf: 'inf', det: 'det',
  dim: 'dim', ker: 'ker', deg: 'deg', gcd: 'gcd', mod: 'mod', bmod: 'mod',
  pmod: 'mod',
};

const BLACKBOARD: Record<string, string> = {
  R: 'ℝ', N: 'ℕ', Z: 'ℤ', Q: 'ℚ', C: 'ℂ', P: 'ℙ', H: 'ℍ', F: '𝔽',
};

const SUPERSCRIPT: Record<string, string> = {
  '0': '⁰', '1': '¹', '2': '²', '3': '³', '4': '⁴', '5': '⁵', '6': '⁶',
  '7': '⁷', '8': '⁸', '9': '⁹', '+': '⁺', '-': '⁻', '−': '⁻', '=': '⁼',
  '(': '⁽', ')': '⁾', a: 'ᵃ', b: 'ᵇ', c: 'ᶜ', d: 'ᵈ', e: 'ᵉ', f: 'ᶠ',
  g: 'ᵍ', h: 'ʰ', i: 'ⁱ', j: 'ʲ', k: 'ᵏ', l: 'ˡ', m: 'ᵐ', n: 'ⁿ', o: 'ᵒ',
  p: 'ᵖ', r: 'ʳ', s: 'ˢ', t: 'ᵗ', u: 'ᵘ', v: 'ᵛ', w: 'ʷ', x: 'ˣ', y: 'ʸ',
  z: 'ᶻ', ' ': ' ', '′': '′', '°': '°',
};

const SUBSCRIPT: Record<string, string> = {
  '0': '₀', '1': '₁', '2': '₂', '3': '₃', '4': '₄', '5': '₅', '6': '₆',
  '7': '₇', '8': '₈', '9': '₉', '+': '₊', '-': '₋', '−': '₋', '=': '₌',
  '(': '₍', ')': '₎', a: 'ₐ', e: 'ₑ', h: 'ₕ', i: 'ᵢ', j: 'ⱼ', k: 'ₖ',
  l: 'ₗ', m: 'ₘ', n: 'ₙ', o: 'ₒ', p: 'ₚ', r: 'ᵣ', s: 'ₛ', t: 'ₜ',
  u: 'ᵤ', v: 'ᵥ', x: 'ₓ', ' ': ' ',
};

function readBraceGroup(input: string, start: number): { content: string; end: number } | null {
  if (input[start] !== '{') return null;
  let depth = 0;
  for (let i = start; i < input.length; i++) {
    const ch = input[i];
    if (ch === '\\') {
      i++;
      continue;
    }
    if (ch === '{') depth++;
    else if (ch === '}') {
      depth--;
      if (depth === 0) {
        return { content: input.slice(start + 1, i), end: i + 1 };
      }
    }
  }
  return null;
}

function readArgument(input: string, start: number): { content: string; end: number } | null {
  let i = start;
  while (i < input.length && input[i] === ' ') i++;
  if (input[i] === '{') return readBraceGroup(input, i);
  if (i >= input.length) return null;
  // A single token such as \frac12 or x^2
  if (input[i] === '\\') {
    const match = /^\\[a-zA-Z]+/.exec(input.slice(i));
    if (match) return { content: match[0], end: i + match[0].length };
  }
  // Keep surrogate pairs intact.
  const code = input.codePointAt(i)!;
  const ch = String.fromCodePoint(code);
  return { content: ch, end: i + ch.length };
}

function convertScripts(input: string, converted: { ok: boolean }): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i];
    if (ch === '^' || ch === '_') {
      const isSuper = ch === '^';
      const arg = readArgument(input, i + 1);
      if (!arg) {
        out += ch;
        i++;
        continue;
      }
      const table = isSuper ? SUPERSCRIPT : SUBSCRIPT;
      const value = convertLatex(arg.content, converted);
      const mapped = [...value].map((c) => table[c] ?? '').join('');
      const canMap = [...value].every((c) => table[c] !== undefined);
      if (canMap && value.length > 0) {
        out += mapped;
      } else {
        out += ch + (value.length > 1 ? `(${value})` : value);
        converted.ok = false;
      }
      i = arg.end;
      continue;
    }
    out += ch;
    i++;
  }
  return out;
}

function convertLatex(input: string, converted: { ok: boolean }): string {
  let out = '';
  let i = 0;
  while (i < input.length) {
    const ch = input[i]!;
    if (ch === '\\') {
      const commandMatch = /^\\([a-zA-Z]+|.)/.exec(input.slice(i));
      if (!commandMatch) {
        out += ch;
        i++;
        continue;
      }
      const name = commandMatch[1]!;
      let next = i + commandMatch[0].length;

      // Formatting commands that simply wrap their argument.
      if (['text', 'textrm', 'textbf', 'textit', 'mathrm', 'mathbf', 'mathit', 'mathsf', 'mathtt', 'operatorname', 'boldsymbol', 'bm'].includes(name)) {
        const arg = readArgument(input, next);
        if (arg) {
          const value = ['text', 'textrm', 'textbf', 'textit', 'operatorname'].includes(name)
            ? arg.content
            : convertLatex(arg.content, converted);
          out += value;
          i = arg.end;
          continue;
        }
        converted.ok = false;
        i = next;
        continue;
      }

      if (name === 'mathbb' || name === 'mathcal' || name === 'mathscr' || name === 'mathfrak') {
        const arg = readArgument(input, next);
        if (arg) {
          if (name === 'mathbb') {
            out += [...arg.content].map((c) => BLACKBOARD[c] ?? c).join('');
            if ([...arg.content].some((c) => !BLACKBOARD[c] && /[A-Z]/.test(c))) converted.ok = false;
          } else {
            // Script and fraktur alphabets are not in the superscript-friendly
            // Unicode range; keep the letter and flag the approximation.
            out += arg.content;
            converted.ok = false;
          }
          i = arg.end;
          continue;
        }
      }

      if (name === 'frac' || name === 'dfrac' || name === 'tfrac') {
        const num = readArgument(input, next);
        const den = num ? readArgument(input, num.end) : null;
        if (num && den) {
          const n = convertLatex(num.content, converted);
          const d = convertLatex(den.content, converted);
          const simple = (s: string) => /^[\w.]+$/.test(s);
          out += simple(n) && simple(d) ? `${n}/${d}` : `(${n})/(${d})`;
          i = den.end;
          continue;
        }
      }

      if (name === 'sqrt') {
        const optional = input[next] === '[' ? input.indexOf(']', next) : -1;
        let index: string | null = null;
        if (optional > next) {
          index = input.slice(next + 1, optional);
          next = optional + 1;
        }
        const arg = readArgument(input, next);
        if (arg) {
          const value = convertLatex(arg.content, converted);
          const root = index ? `${convertLatex(index, converted)}√` : '√';
          out += `${root}(${value})`;
          i = arg.end;
          continue;
        }
      }

      if (['left', 'right', 'big', 'Big', 'bigg', 'Bigg', 'bigl', 'bigr', 'Bigl', 'Bigr', 'middle'].includes(name)) {
        i = next;
        continue;
      }
      if (name === '!' || name === ',' || name === ';' || name === ':' || name === ' ' || name === '>' || name === '\\') {
        out += name === '>' ? ' ' : name === '!' ? '' : name === '\\' ? ' ' : ' ';
        i = next;
        continue;
      }

      if (name in SYMBOLS) {
        out += SYMBOLS[name];
        // Keep a space after named functions so `\sin x` reads as "sin x".
        if (/^(sin|cos|tan|cot|sec|csc|arcsin|arccos|arctan|sinh|cosh|tanh|log|ln|lg|exp|lim|max|min|sup|inf|det|dim|ker|deg|gcd|mod)$/.test(name)) {
          if (input[next] && /[a-zA-Z0-9]/.test(input[next]!)) out += ' ';
        }
        i = next;
        continue;
      }

      // Unknown command: drop the backslash, keep the name, flag it.
      converted.ok = false;
      out += commandMatch[0].slice(1);
      i = next;
      continue;
    }

    if (ch === '^' || ch === '_') {
      // Handled by convertScripts on the full argument; shouldn't reach here often.
      out += ch;
      i++;
      continue;
    }

    if (ch === '{' || ch === '}') {
      i++;
      continue;
    }

    if (ch === '~') {
      out += ' ';
      i++;
      continue;
    }

    if (ch === '&') {
      out += ' ';
      i++;
      continue;
    }

    // Collapse whitespace runs the way TeX does.
    if (/\s/.test(ch)) {
      if (!out.endsWith(' ')) out += ' ';
      i++;
      continue;
    }

    out += ch;
    i++;
  }
  return out;
}

export interface UnicodeMath {
  text: string;
  converted: boolean;
}

export function latexToUnicode(latex: string): UnicodeMath {
  const state = { ok: true };
  const withScripts = convertScripts(latex, state);
  let text = convertLatex(withScripts, state);
  text = text.replace(/\s+/g, ' ').trim();
  if (/\\[a-zA-Z]/.test(text)) state.ok = false;
  return { text, converted: state.ok };
}
