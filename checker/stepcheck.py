"""
Step checker for worked solutions written in the YTL (Abitti) math editor.

Reads one JSON request per line on stdin and writes one JSON response per line on stdout.
Request:  {"id": "...", "items": [{"kind": "math"|"text", "value": "<latex or text>"}, ...]}
Response: {"id": "...", "results": [ {index, latex, status, message, parsed} ... ]}

status: ok | warn | error | info | unknown
"""
import json
import re
import signal
import sys
import time
import random
import warnings

warnings.filterwarnings("ignore")

import sympy as sp
from sympy import S, E, pi, Symbol
from sympy.core.function import AppliedUndef
from sympy.parsing.latex import parse_latex

import physics

ITEM_TIMEOUT = 6  # seconds per math item
REQUEST_BUDGET = 30  # seconds for a whole request: the steps after that are reported as not checked

FUNC_NAMES = {"f", "g", "h", "F", "G", "H", "p", "q", "r", "s", "v", "u", "D", "P", "N", "T", "V", "A"}


class Timeout(BaseException):
    """A step took too long. Not an Exception, so no "except Exception" (here or inside SymPy) swallows it."""


def _alarm(signum, frame):
    raise Timeout()


signal.signal(signal.SIGALRM, _alarm)


def _start_timer(seconds):
    # repeats every second after the first shot: if something does swallow a Timeout, the next one still ends the step
    signal.setitimer(signal.ITIMER_REAL, seconds, 1.0)


def _stop_timer():
    signal.setitimer(signal.ITIMER_REAL, 0)


class _Limit:
    """A shorter time limit for one optional attempt inside a step (with _Limit(1.5) as lim: ...). If the attempt
    runs out of time it is given up (lim.timed_out) and the step goes on with what is left of its own time."""

    def __init__(self, seconds):
        self.seconds = seconds
        self.timed_out = False

    def __enter__(self):
        self.outer = signal.getitimer(signal.ITIMER_REAL)[0]
        self.t0 = time.monotonic()
        self.inner = self.outer == 0 or self.seconds < self.outer
        if self.inner:
            signal.setitimer(signal.ITIMER_REAL, self.seconds, 1.0)
        return self

    def __exit__(self, etype, value, tb):
        if not self.inner:
            return False  # the step's own limit is the nearer one: its Timeout is the step's
        if self.outer:
            signal.setitimer(signal.ITIMER_REAL, max(0.05, self.outer - (time.monotonic() - self.t0)), 1.0)
        else:
            signal.setitimer(signal.ITIMER_REAL, 0)
        if etype is Timeout:
            self.timed_out = True
            return True
        return False


# ---------------------------------------------------------------- normalisation

CONNECTIVE_TEXT = {
    "tai": "OR", "or": "OR", "eller": "OR",
    "ja": "AND", "and": "AND", "och": "AND",
    # Finnish/English reasoning words inside a formula split it into steps, like ⇔ and ⇒
    "eli": "IFF", "elikkä": "IFF", "i.e.": "IFF",
    "joten": "IMP", "siis": "IMP", "niin": "IMP", "so": "IMP", "hence": "IMP", "thus": "IMP", "så": "IMP",
}


def normalise(latex: str) -> str:
    s = latex.replace("\u00a0", " ").strip()
    s = re.sub(r"\\(?:left|right|middle|big|Big|bigg|Bigg)(?![a-zA-Z])", "", s)
    # "|| +4", "|| \pm\sqrt{()}": a note on what is done to both sides next, not part of the formula
    s = re.split(r"\|\s*\||\\\||\\Vert|\\lVert|\\parallel", s, maxsplit=1)[0]
    s = re.sub(r"\\mathrm\{([^{}]*)\}", r"\1", s)
    s = re.sub(r"\\operatorname\{([^{}]*)\}", r"\\\1", s)
    # connectives written as text
    def text_repl(m):
        word = m.group(1).strip().lower()
        if word in CONNECTIVE_TEXT:
            return " @%s@ " % CONNECTIVE_TEXT[word]
        return " "  # units and other words are dropped
    s = re.sub(r"\\text\{([^{}]*)\}", text_repl, s)
    for tok, rep in [("\\Leftrightarrow", "@IFF@"), ("\\iff", "@IFF@"), ("⇔", "@IFF@"),
                     ("\\Rightarrow", "@IMP@"), ("\\implies", "@IMP@"), ("⇒", "@IMP@"),
                     ("\\Leftarrow", "@RIMP@"), ("\\vee", "@OR@"), ("\\lor", "@OR@"),
                     ("\\wedge", "@AND@"), ("\\land", "@AND@")]:
        s = s.replace(tok, " %s " % rep)
    # decimal comma: 0{,}5 or 0,5
    s = re.sub(r"(\d)\{,\}(\d)", r"\1.\2", s)
    s = re.sub(r"(\d),(\d)", r"\1.\2", s)
    # degrees
    s = re.sub(r"(\d+(?:\.\d+)?)\s*(?:°|\^\{?\\circ\}?)", r"(\\frac{\1\\pi}{180})", s)
    s = s.replace("‰", "\\cdot\\frac{1}{1000}").replace("%", "\\cdot\\frac{1}{100}")
    s = s.replace("\\lg", "\\log_{10}")
    s = s.replace("\\neq", " @NE@ ").replace("\\ne ", " @NE@ ").replace("\\ne", " @NE@ ").replace("≠", " @NE@ ")
    s = s.replace("\\leq", "\\le").replace("\\geq", "\\ge").replace("≤", "\\le").replace("≥", "\\ge")
    s = re.sub(r"\\approx(?![a-zA-Z])|\\simeq(?![a-zA-Z])|≈", " @APPROX@ ", s)
    s = s.replace("\\times", "\\cdot").replace("·", "\\cdot")
    s = s.replace("\\,", " ").replace("\\ ", " ").replace("\\;", " ").replace("\\!", "")
    s = re.sub(r"\\mathrm\s*d\s*([a-z])", r" d\1", s)
    return s.strip()


def split_top(s: str, seps):
    """Split string on separators that appear at brace/paren depth 0. Returns (parts, found_seps)."""
    parts, found, depth, buf, i = [], [], 0, "", 0
    seps_sorted = sorted(seps, key=len, reverse=True)
    while i < len(s):
        c = s[i]
        if c in "{([":
            depth += 1
        elif c in "})]":
            depth -= 1
        if depth == 0:
            hit = None
            for sep in seps_sorted:
                if s.startswith(sep, i):
                    # do not treat \le inside \left etc. (already stripped) ; avoid matching \leq prefix issues
                    hit = sep
                    break
            if hit:
                parts.append(buf)
                found.append(hit)
                buf = ""
                i += len(hit)
                continue
        buf += c
        i += 1
    parts.append(buf)
    return parts, found


# ---------------------------------------------------------------- parsing

def _resolve_ambig(r):
    try:
        from lark import Tree
        while isinstance(r, Tree):
            r = r.children[0]
    except ImportError:
        pass
    return r


def parse_expr(tex: str):
    tex = tex.strip()
    if not tex:
        raise ValueError("empty expression")
    err = None
    for backend in ("antlr", "lark"):
        try:
            r = parse_latex(tex, backend=backend)
            r = _resolve_ambig(r)
            if isinstance(r, sp.Basic):
                return r
        except Exception as e:  # noqa
            err = e
    raise ValueError("could not parse '%s'" % tex) from err


class Context:
    def __init__(self):
        self.funcs = {}  # name -> (var, expr)
        self.reset = False
        self.sides = []

    def fix(self, expr):
        """Post-process a parsed expression: e -> E, implicit products, user-defined functions."""
        for sym, const in ((Symbol("e"), E), (Symbol("pi"), pi), (Symbol("π"), pi)):
            if sym in expr.free_symbols:
                expr = expr.subs(sym, const)
        if expr.atoms(sp.Float):
            expr = expr.xreplace({f: sp.nsimplify(f, rational=True) for f in expr.atoms(sp.Float)})

        def repl_undef(node):
            if isinstance(node, AppliedUndef):
                name = type(node).__name__
                args = [repl_undef(a) for a in node.args]
                base = name.rstrip("'")
                order = len(name) - len(base)
                if base in self.funcs:
                    var, body = self.funcs[base]
                    if order:
                        body = sp.diff(body, var, order)
                    return body.subs(var, args[0]) if args else body
                if base == "D" and order == 0 and len(args) == 1:
                    syms = sorted(args[0].free_symbols, key=str)
                    if len(syms) == 1:
                        return sp.diff(args[0], syms[0])
                if base not in FUNC_NAMES and order == 0 and len(args) == 1:
                    return Symbol(base) * args[0]  # x(x+1) means multiplication
                return type(node)(*args)
            if node.args:
                return node.func(*[repl_undef(a) for a in node.args]) if not isinstance(node, (sp.Symbol, sp.Number)) else node
            return node

        try:
            expr = repl_undef(expr)
        except Exception:
            pass
        try:
            expr = _doit(expr)
        except Exception:
            pass
        return expr


def _number_limits(e):
    return all(len(l) == 3 and l[1].is_number and l[2].is_number for l in e.limits)


def _doit(expr):
    """doit(), except that a sum or product up to a symbol (n) stays as written: SymPy's search for its closed form
    can take minutes. Those are compared by sampling instead (is_identity)."""
    if not expr.has(sp.Sum, sp.Product):
        return expr.doit()
    held = {}

    def hold(e):
        if _number_limits(e):
            return e.doit()
        d = sp.Dummy("held")
        held[d] = e
        return d

    out = expr.replace(lambda e: isinstance(e, (sp.Sum, sp.Product)), hold).doit()
    return out.xreplace(held) if held else out


def unknowns(expr):
    return sorted([s for s in expr.free_symbols if isinstance(s, Symbol)], key=str)


# ---------------------------------------------------------------- semantics

def _integer_symbols(expr):
    """Symbols that only make sense as whole numbers: limits of sums and products, arguments of factorials and
    binomial coefficients. Sampling gives them small integers (a sum up to n = 1.37 means nothing)."""
    out = set()
    for e in expr.atoms(sp.Sum, sp.Product):
        for l in e.limits:
            for bound in l[1:]:
                out |= bound.free_symbols
    for e in expr.atoms(sp.factorial, sp.binomial):
        for arg in e.args:
            out |= arg.free_symbols
    return out


def _sample_value(expr, vals):
    v = expr.subs(vals)
    if v.has(sp.Sum, sp.Product):
        v = v.doit()  # number limits now: a finite sum
    return complex(sp.N(v))


def is_identity(a, b):
    """True / False / None (unknown) for a == b as expressions."""
    discrete = (a - b).has(sp.Sum, sp.Product)
    d = None
    if not discrete:  # simplify() on a symbolic sum can run for minutes; sums are compared by sampling
        try:
            d = sp.simplify(a - b)
            if d == 0:
                return True
        except Exception:
            d = None
    syms = list((a - b).free_symbols)
    whole = _integer_symbols(a) | _integer_symbols(b)
    # numeric sampling
    rnd = random.Random(7)
    agree, tested = 0, 0
    for _ in range(12):
        # whole-number symbols descend in name order (n above k), so n - k and binomials stay meaningful
        vals = {s: sp.Float(rnd.uniform(0.3, 2.7)) for s in syms if s not in whole}
        top = rnd.randint(5, 9)
        for s_ in sorted(whole & set(syms), key=str, reverse=True):
            vals[s_] = sp.Integer(top)
            top = rnd.randint(1, max(1, top - 1))
        try:
            va = _sample_value(a, vals)
            vb = _sample_value(b, vals)
        except Exception:
            continue
        if any(map(lambda z: z != z, [va.real, vb.real])):
            continue
        tested += 1
        if abs(va - vb) <= 1e-8 * max(1.0, abs(va), abs(vb)):
            agree += 1
        else:
            return False
    if tested >= 3 and agree == tested:
        return True
    if not syms and d is not None:
        try:
            return bool(abs(complex(sp.N(d))) < 1e-10)
        except Exception:
            return None
    return None


REL = {"=": sp.Eq, "<": sp.Lt, ">": sp.Gt, "\\le": sp.Le, "\\ge": sp.Ge, "@NE@": sp.Ne}


class Condition:
    """A set-valued statement: union (OR) of conjunctions (AND) of relations."""

    def __init__(self, disjuncts):
        self.disjuncts = disjuncts  # list[list[Relational]]

    def symbols(self):
        out = set()
        for conj in self.disjuncts:
            for r in conj:
                out |= r.free_symbols
        return sorted(out, key=str)

    def solution_set(self, var):
        total = S.EmptySet
        for conj in self.disjuncts:
            part = S.Reals
            for r in conj:
                if isinstance(r, sp.Ne):
                    part = sp.Intersection(part, sp.Complement(S.Reals, sp.solveset(sp.Eq(r.lhs, r.rhs), var, S.Reals)))
                elif isinstance(r, sp.Eq):
                    part = sp.Intersection(part, sp.solveset(r.lhs - r.rhs, var, S.Reals))
                else:
                    part = sp.Intersection(part, sp.solveset(r, var, S.Reals))
            total = sp.Union(total, part)
        return sp.simplify(total) if not isinstance(total, sp.ConditionSet) else total


def fmt_set(sset):
    try:
        if isinstance(sset, sp.FiniteSet):
            return "\\{" + ", ".join(sp.latex(x) for x in sset) + "\\}"
        return sp.latex(sset)
    except Exception:
        return str(sset)


def _solvable_for(eq, v):
    """Whether solving eq for v is worth trying: no sums, products, factorials or binomials, and if it is a
    polynomial in v, of degree at most 4 (a general solution of a higher one says nothing about a step)."""
    e = eq.lhs - eq.rhs
    if e.has(sp.Sum, sp.Product, sp.factorial, sp.binomial):
        return False
    try:
        num = sp.fraction(sp.together(e))[0]
        if num.is_polynomial(v):
            return sp.Poly(num, v).degree() <= 4
    except Exception:
        pass
    return sp.count_ops(e) <= 80


def compare_conditions(prev: Condition, cur: Condition, connective: str):
    """Return (status, message) for moving from prev to cur."""
    syms_p, syms_c = prev.symbols(), cur.symbols()
    if len(syms_p) == 1 and len(syms_c) == 1 and syms_p == syms_c:
        v = syms_p[0]
        A = prev.solution_set(v)
        B = cur.solution_set(v)
        if isinstance(A, sp.ConditionSet) or isinstance(B, sp.ConditionSet):
            return "unknown", "Could not solve this step symbolically; check it by hand."
        lost = sp.simplify(sp.Complement(A, B))
        extra = sp.simplify(sp.Complement(B, A))
        if lost == S.EmptySet and extra == S.EmptySet:
            return "ok", "Equivalent to the previous step (solution set $%s$)." % fmt_set(B)
        if lost != S.EmptySet and extra == S.EmptySet:
            if connective == "RIMP":
                return "ok", "Reverse implication holds."
            return "error", "Solutions lost compared with the previous step: $%s$." % fmt_set(lost)
        if lost == S.EmptySet and extra != S.EmptySet:
            if connective == "IMP":
                return "ok", "Implication holds; new candidates $%s$ must be checked against the original." % fmt_set(extra)
            return "warn", ("Not equivalent: this step adds solutions $%s$. Fine if you wrote ⇒ (e.g. after squaring) "
                            "and check the candidates later." % fmt_set(extra))
        return "error", "Not equivalent to the previous step: previous gives $%s$, this gives $%s$." % (fmt_set(A), fmt_set(B))
    # multi-variable or parameter case: single equation vs single equation, proportionality test
    if (len(prev.disjuncts) == 1 and len(cur.disjuncts) == 1 and len(prev.disjuncts[0]) == 1
            and len(cur.disjuncts[0]) == 1 and isinstance(prev.disjuncts[0][0], sp.Eq) and isinstance(cur.disjuncts[0][0], sp.Eq)):
        p, c = prev.disjuncts[0][0], cur.disjuncts[0][0]
        if set(syms_p) & set(syms_c):
            # each attempt has a short limit of its own: an equation SymPy cannot solve quickly is left uncompared
            # instead of using up the step's time
            with _Limit(1.5):
                try:
                    ratio = sp.simplify((c.lhs - c.rhs) / (p.lhs - p.rhs))
                    if ratio.is_number and ratio != 0:
                        return "ok", "Equivalent to the previous step (multiplied by a nonzero constant)."
                except Exception:
                    pass
            # try solving for a shared symbol
            for v in sorted(set(syms_p) & set(syms_c), key=str):
                if not (_solvable_for(p, v) and _solvable_for(c, v)):
                    continue
                with _Limit(1.5):
                    try:
                        sp1 = set(sp.solve(p, v))
                        sc1 = set(sp.solve(c, v))
                        if sp1 and sc1:
                            if all(any(sp.simplify(a - b) == 0 for b in sc1) for a in sp1) and \
                               all(any(sp.simplify(a - b) == 0 for b in sp1) for a in sc1):
                                return "ok", "Equivalent to the previous step (same solution for $%s$)." % sp.latex(v)
                            new = sorted(set(syms_c) - set(syms_p), key=str)
                            if new and set(syms_p) - set(syms_c):
                                # each line has a symbol the other lacks ("a = 2x", then "b = -1/x"): a new relation,
                                # not a rewrite of the previous one
                                return "info", "A new relation (it brings in $%s$), not compared with the previous step." % ", ".join(sp.latex(x) for x in new)
                            return "warn", "Solving for $%s$ gives different results than the previous step." % sp.latex(v)
                    except Exception:
                        continue
    if not (set(syms_p) & set(syms_c)):
        return "info", "New equation (different unknowns), not compared with the previous step."
    return "unknown", "Could not compare this step with the previous one automatically."


# ---------------------------------------------------------------- statement handling

def parse_relational_chain(tex, ctx: Context):
    parts, rels = split_top(tex, ["\\le", "\\ge", "@NE@", "@APPROX@", "=", "<", ">"])
    exprs = []
    for ptex in parts:
        if "\\pm" in ptex or "\\mp" in ptex:
            raise ValueError("PM")
        exprs.append(ctx.fix(parse_expr(ptex)))
    ctx.sides = parts  # as written: "≈" reads the number of digits from them
    return exprs, rels


def expand_pm(tex):
    if "\\pm" not in tex and "\\mp" not in tex:
        return [tex]
    a = tex.replace("\\pm", "+", 1).replace("\\mp", "-", 1)
    b = tex.replace("\\pm", "-", 1).replace("\\mp", "+", 1)
    return expand_pm(a) + expand_pm(b)


def analyse_statement(tex, ctx: Context, prev_cond, connective):
    """Analyse one statement (no IFF/IMP inside). Returns (status, message, parsed_latex, new_condition_or_None)."""
    # OR / AND structure, plus top-level commas
    or_parts, _ = split_top(tex, ["@OR@"])
    disjuncts = []
    shown = []
    identity_msgs = []
    worst = "ok"
    order = {"ok": 0, "info": 0, "unknown": 1, "warn": 2, "error": 3}

    def bump(st):
        nonlocal worst
        if order[st] > order[worst]:
            worst = st

    for op in or_parts:
        and_parts, _ = split_top(op, ["@AND@"])
        # comma-separated list "x=2, x=-2" -> OR when all same single var on LHS
        expanded_and = []
        for ap in and_parts:
            cparts, _ = split_top(ap, [","])
            expanded_and.extend(cparts if len(cparts) > 1 else [ap])
        comma_or = False
        if len(expanded_and) > 1 and len(and_parts) == 1:
            lhs = [re.match(r"^\s*([a-zA-Z])\s*=", p) for p in expanded_and]
            if all(lhs) and len({m.group(1) for m in lhs}) == 1:
                comma_or = True
        groups = [[p] for p in expanded_and] if comma_or else [expanded_and]
        for grp in groups:
            pm_variants = [expand_pm(p) for p in grp]
            # pm inside a group: each variant becomes its own disjunct
            import itertools
            for combo in itertools.product(*pm_variants):
                conj = []
                for ptex in combo:
                    exprs, rels = parse_relational_chain(ptex, ctx)
                    shown.append(" ".join(
                        sp.latex(exprs[i]) + (" " + ({"@NE@": "\\ne", "@APPROX@": "\\approx"}.get(rels[i], rels[i])) + " " if i < len(rels) else "")
                        for i in range(len(exprs))))
                    if not rels:
                        continue  # bare expression
                    # function definition f(x) = ...
                    if len(exprs) == 2 and rels[0] == "=":
                        lhs_raw = parse_expr(split_top(ptex, ["="])[0][0])
                        if isinstance(lhs_raw, AppliedUndef) and len(lhs_raw.args) == 1 and isinstance(lhs_raw.args[0], Symbol) \
                                and type(lhs_raw).__name__ in FUNC_NAMES:
                            name = type(lhs_raw).__name__
                            if name not in ctx.funcs:
                                ctx.funcs[name] = (lhs_raw.args[0], exprs[1])
                                ctx.reset = True
                                identity_msgs.append("Defines $%s(%s) = %s$." % (name, sp.latex(lhs_raw.args[0]), sp.latex(exprs[1])))
                                continue
                    # chain analysis
                    cond_rel = None
                    for i, r in enumerate(rels):
                        a, b = exprs[i], exprs[i + 1]
                        last = i == len(rels) - 1
                        if r == "=":
                            ident = is_identity(a, b)
                            if ident is True:
                                continue
                            free = (a - b).free_symbols
                            if not free:
                                if ident is False:
                                    bump("error")
                                    identity_msgs.append("$%s = %s$ is false (left ≈ %s, right ≈ %s)." % (
                                        sp.latex(a), sp.latex(b), _num(a), _num(b)))
                                else:
                                    bump("unknown")
                                    identity_msgs.append("Could not verify $%s = %s$." % (sp.latex(a), sp.latex(b)))
                                continue
                            if last and len(rels) == 1:
                                cond_rel = sp.Eq(a, b, evaluate=False)
                            elif last:
                                cond_rel = sp.Eq(a, b, evaluate=False)
                            else:
                                if ident is False:
                                    bump("error")
                                    identity_msgs.append("$%s$ and $%s$ are not equal as expressions." % (sp.latex(a), sp.latex(b)))
                                else:
                                    bump("unknown")
                                    identity_msgs.append("Could not verify $%s = %s$." % (sp.latex(a), sp.latex(b)))
                        elif r == "@APPROX@":
                            # "≈": two numbers that agree as far as the rounded one is written; with symbols, not checked
                            if (a - b).free_symbols:
                                continue
                            try:
                                va, vb = float(sp.N(a)), float(sp.N(b))
                            except Exception:
                                bump("unknown")
                                identity_msgs.append("Could not verify $%s \\approx %s$." % (sp.latex(a), sp.latex(b)))
                                continue
                            place = physics.last_place(ctx.sides[i + 1]) or physics.last_place(ctx.sides[i])
                            if not physics.close(va, vb, place if place is not None else 0.005 * max(abs(va), abs(vb))):
                                bump("error")
                                identity_msgs.append("$%s \\approx %s$ does not hold (left ≈ %s, right ≈ %s)." % (
                                    sp.latex(a), sp.latex(b), _num(a), _num(b)))
                        else:
                            fn = REL[r]
                            rel = fn(a, b)
                            if rel in (sp.true, sp.false):
                                if rel == sp.false:
                                    bump("error")
                                    identity_msgs.append("The inequality is false.")
                                continue
                            cond_rel = rel
                    if cond_rel is not None:
                        if cond_rel in (sp.true, sp.false):
                            continue
                        conj.append(cond_rel)
                if conj:
                    disjuncts.append(conj)

    parsed = " \\;\\lor\\; ".join(shown) if shown else ""
    cond = Condition(disjuncts) if disjuncts else None
    msgs = list(identity_msgs)
    if cond is not None:
        if prev_cond is not None:
            st, m = compare_conditions(prev_cond, cond, connective)
            bump(st)
            msgs.append(m)
        else:
            syms = cond.symbols()
            if len(syms) == 1:
                try:
                    sset = cond.solution_set(syms[0])
                    if not isinstance(sset, sp.ConditionSet):
                        msgs.append("Equation/condition; solution set $%s$." % fmt_set(sset))
                except Exception:
                    pass
            elif syms:
                msgs.append("Equation/condition in $%s$." % ", ".join(sp.latex(x) for x in syms))
            # a lone two-sided equality that is not an identity may be a wrong simplification
            if prev_cond is None and len(cond.disjuncts) == 1 and len(cond.disjuncts[0]) == 1 \
                    and isinstance(cond.disjuncts[0][0], sp.Eq):
                rel = cond.disjuncts[0][0]
                if _looks_like_rewrite(rel.lhs, rel.rhs):
                    msgs.insert(0, "Looks like a rewrite, but the sides are not equal (e.g. %s). If this line was "
                                   "meant as a simplification, it is wrong." % _counter(rel.lhs, rel.rhs))
                    bump("warn")
            if prev_cond is None and worst == "ok":
                worst = "info"
    elif not msgs:
        msgs.append("Expression or computation step; all equalities hold." if "=" in tex else "Expression.")
    elif worst == "ok" and identity_msgs:
        pass
    if worst == "ok" and cond is None and any("=" in tex for _ in [0]) and not identity_msgs:
        msgs = ["All equalities in this line hold."]
    return worst, " ".join(msgs), parsed, cond


def _looks_like_rewrite(a, b):
    """Heuristic: both sides are polynomials in the same single variable with equal degree and leading coefficient."""
    syms = (a - b).free_symbols
    if len(syms) != 1:
        return False
    v = next(iter(syms))
    try:
        pa, pb = sp.Poly(sp.expand(a), v), sp.Poly(sp.expand(b), v)
    except Exception:
        return False
    return pa.degree() >= 1 and pa.degree() == pb.degree() and pa.LC() == pb.LC() \
        and v in a.free_symbols and v in b.free_symbols


def _counter(a, b):
    syms = sorted((a - b).free_symbols, key=str)
    for trial in (1, 2, 3, -1):
        vals = {v: trial for v in syms}
        try:
            va, vb = sp.nsimplify(a.subs(vals)), sp.nsimplify(b.subs(vals))
            if sp.simplify(va - vb) != 0 and va.is_finite and vb.is_finite:
                at = ", ".join("%s = %s" % (sp.latex(v), trial) for v in syms)
                return "at $%s$: $%s$ vs $%s$" % (at, sp.latex(va), sp.latex(vb))
        except Exception:
            continue
    return "for most values"


def _num(x):
    try:
        v = complex(sp.N(x))
        if abs(v.imag) < 1e-12:
            return "%.6g" % v.real
        return "%.4g%+.4gi" % (v.real, v.imag)
    except Exception:
        return "?"


_NOT_A_CHAIN = re.compile(r"\\le(?![a-zA-Z])|\\ge(?![a-zA-Z])|[<>]|@(?:IFF|IMP|RIMP|OR|AND|NE)@|\\pm|\\mp")


def _physics_line(raw, ph, ctx):
    """A physics line with numbers ("a = F/m = 12 N / 3,0 kg = 4,0 m/s²"), read by physics.py. Returns
    (status, message) or None when the ordinary checks should read it. Letters straight after a number are first
    tried as units; that reading is kept only if it confirms the line."""
    marked, names = physics.mark_units(raw, True)
    explicit = all(e for _, e in names.values())
    attempts = [(marked, names, explicit)]
    if not explicit:
        attempts.append(physics.mark_units(raw, False) + (True,))
    doubt = False
    for marked, names, final in attempts:
        tex = normalise(marked)
        if _NOT_A_CHAIN.search(tex):
            return None
        parts, rels = split_top(tex, ["@APPROX@", "="])
        if len(parts) < 2 or not all(p.strip() for p in parts):
            return None
        keep = (dict(ph.given), dict(ph.formula))
        try:
            sides = [physics.Side(p, ctx.fix(parse_expr(p)), names) for p in parts]
            out = ph.line(sides, rels, names, is_identity, sp.latex)
        except Timeout:
            raise
        except Exception:
            out = None
        if out is not None and (final or out[0] == "ok"):
            return out
        if final:
            # read with units the line had a fault, read without them it says nothing: not a verdict either way
            return ("unknown", physics.HINT) if doubt else None
        ph.given, ph.formula = keep  # the loose reading did not confirm the line: forget what it took from it
        doubt = out is not None and out[0] in ("unknown", "warn", "error")
    return None


def check(items, mode=None):
    ph = physics.Physics() if mode == "physics" else None
    ctx = Context()
    results = []
    prev_cond = None
    prev_last_expr_tex = None
    pending_connective = "UNK"
    deadline = time.monotonic() + REQUEST_BUDGET
    for idx, item in enumerate(items):
        if item.get("kind") != "math":
            txt = item.get("value", "")
            # a new sub-task ("b)", "2)", "Vastaus:") starts a fresh chain of conditions
            if re.search(r"(^|\s)([a-hA-H]|\d{1,2})\)\s*$|(^|\s)([a-hA-H]|\d{1,2})\)\s|^\s*(vastaus|answer|svar)\b", txt, re.I):
                prev_cond = None
            if re.search(r"⇔|<=>|\biff\b|\beli\b", txt, re.I):
                pending_connective = "IFF"
            elif re.search(r"⇒|=>|\bjoten\b|\bsiis\b|\bhence\b|\bso\b|\bthus\b", txt, re.I):
                pending_connective = "IMP"
            continue
        raw = item.get("value", "")
        if ph is not None:
            left = deadline - time.monotonic()
            got = None
            if left > 0.5:
                _start_timer(min(ITEM_TIMEOUT, left))
                try:
                    got = _physics_line(raw, ph, ctx)
                except Timeout:
                    got = None
                finally:
                    _stop_timer()
            if got is not None:
                results.append({"index": idx, "segment": 0, "latex": raw, "status": got[0], "message": got[1], "parsed": ""})
                prev_cond = None
                prev_last_expr_tex = None
                pending_connective = "UNK"
                continue
        tex = normalise(raw)
        # line continuing previous chain: "= ..."
        if re.match(r"^(=|<|>|\\le|\\ge)", tex) and prev_last_expr_tex:
            tex = prev_last_expr_tex + " " + tex
        segments, seps = split_top(tex, ["@IFF@", "@IMP@", "@RIMP@"])
        connective = pending_connective
        pending_connective = "UNK"
        for sidx, seg in enumerate(segments):
            seg = seg.strip()
            if not seg:
                continue
            if sidx > 0:
                connective = {"@IFF@": "IFF", "@IMP@": "IMP", "@RIMP@": "RIMP"}[seps[sidx - 1]]
            left = deadline - time.monotonic()
            if left <= 0.5:
                results.append({"index": idx, "segment": sidx, "latex": raw if len(segments) == 1 else seg, "status": "unknown",
                                "message": "Not checked: the check of this answer ran out of time.", "parsed": ""})
                continue
            _start_timer(min(ITEM_TIMEOUT, left))
            try:
                ctx.reset = False
                status, msg, parsed, cond = analyse_statement(seg, ctx, prev_cond, connective)
                if ctx.reset:
                    prev_cond = None
                if cond is not None:
                    prev_cond = cond
                if ph is not None and status == "warn" and msg.startswith("Solving for"):
                    # in physics the next line is often another formula, or the same one with a quantity that is zero
                    status, msg = "info", "Not the same relation as the previous line (fine when another formula is used or a quantity is zero)."
            except Timeout:
                status, msg, parsed = "unknown", "Timed out while checking this step.", ""
            except Exception as e:  # noqa
                status, msg, parsed = "unknown", "Could not interpret this formula (%s)." % _short(e), ""
            finally:
                _stop_timer()
            results.append({"index": idx, "segment": sidx, "latex": raw if len(segments) == 1 else seg,
                            "status": status, "message": msg, "parsed": parsed})
            # remember last part of chain for continuation lines
            parts, _ = split_top(seg, ["\\le", "\\ge", "=", "<", ">"])
            prev_last_expr_tex = parts[-1] if parts else None
            connective = "UNK"
    return results


def _short(e):
    s = str(e).split("\n")[0]
    return s[:90]


def main():
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
            res = check(req.get("items", []), req.get("mode"))
            out = {"id": req.get("id"), "results": res}
        except Exception as e:  # noqa
            out = {"id": None, "error": str(e)}
        sys.stdout.write(json.dumps(out) + "\n")
        sys.stdout.flush()


if __name__ == "__main__":
    main()
