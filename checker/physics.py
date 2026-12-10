"""Physics lines for the step checker (stepcheck.py, mode "physics").

A physics answer is not a chain of equivalent equations: it names a formula, puts values with units into it and
rounds the result. This module reads such lines:

    a = F/m = 12 N / 3,0 kg = 4,0 m/s²

- units are real quantities (N is kg·m/s², km is 1000 m), so both the unit and the value of each "=" are checked;
- a value follows from a formula when the symbols have values given on earlier lines ("m = 3,0 kg");
- a result may be rounded: it has to agree to the digits that are written.

Units count when they are written as text (\\text{m}, \\mathrm{m}) or after a number and a space ("12\\ m"). Letters
straight after a number ("12m") are tried as units too, but such a reading may only confirm a line, never fault it:
"2mg" is two milligrams or 2·m·g. Lines without numbers go through the ordinary checks of stepcheck.py.
"""
import math
import re

import sympy as sp
from sympy import Rational, Symbol

BASE_NAMES = ("m", "kg", "s", "A", "K", "mol", "cd", "degC")
BASE = {n: Symbol("unit_" + n, positive=True) for n in BASE_NAMES}
_m, _kg, _s, _A, _K, _mol, _cd, _degC = (BASE[n] for n in BASE_NAMES)
BASE_SET = set(BASE.values())

_N = _kg * _m / _s**2
_J = _N * _m
_W = _J / _s
_C = _A * _s
_V = _W / _A
_Wb = _V * _s

# unit -> value in base units; the ones in NO_PREFIX take no prefix (min is a minute, not a milli-inch)
UNITS = {
    "m": _m, "g": _kg / 1000, "s": _s, "A": _A, "K": _K, "mol": _mol, "cd": _cd,
    "N": _N, "J": _J, "W": _W, "Pa": _N / _m**2, "Hz": 1 / _s, "C": _C, "V": _V, "Ω": _V / _A, "ohm": _V / _A,
    "F": _C / _V, "T": _Wb / _m**2, "Wb": _Wb, "H": _Wb / _A, "Bq": 1 / _s, "Gy": _J / _kg, "Sv": _J / _kg,
    "eV": Rational("1.602176634e-19") * _J, "Wh": 3600 * _J, "l": _m**3 / 1000, "L": _m**3 / 1000,
    "bar": 100000 * _N / _m**2, "atm": 101325 * _N / _m**2, "t": 1000 * _kg, "u": Rational("1.66053906660e-27") * _kg,
    "min": 60 * _s, "h": 3600 * _s, "d": 86400 * _s, "rad": sp.Integer(1), "°C": _degC,
}
NO_PREFIX = {"min", "h", "d", "t", "u", "bar", "atm", "rad", "°C", "ohm", "mol", "cd"}
PREFIX = {"k": 3, "M": 6, "G": 9, "T": 12, "m": -3, "µ": -6, "μ": -6, "n": -9, "p": -12, "f": -15, "c": -2, "d": -1, "h": 2}

# how a unit is written back, by its powers of (m, kg, s, A, K, mol, cd)
NAMED = {
    (1, 0, -1, 0, 0, 0, 0): "m/s", (1, 0, -2, 0, 0, 0, 0): "m/s^2", (1, 1, -2, 0, 0, 0, 0): "N", (2, 1, -2, 0, 0, 0, 0): "J",
    (2, 1, -3, 0, 0, 0, 0): "W", (-1, 1, -2, 0, 0, 0, 0): "Pa", (0, 0, -1, 0, 0, 0, 0): "1/s", (0, 0, 1, 1, 0, 0, 0): "C",
    (2, 1, -3, -1, 0, 0, 0): "V", (2, 1, -3, -2, 0, 0, 0): "\\Omega", (0, 1, -2, -1, 0, 0, 0): "T", (2, 1, -2, -1, 0, 0, 0): "Wb",
    (1, 1, -1, 0, 0, 0, 0): "kg\\,m/s", (-3, 1, 0, 0, 0, 0, 0): "kg/m^3", (0, 1, -2, 0, 0, 0, 0): "N/m", (2, 0, -2, 0, 0, 0, 0): "J/kg",
    (2, 0, -2, 0, -1, 0, 0): "J/(kg\\,K)", (-2, -1, 4, 2, 0, 0, 0): "F", (2, 1, -2, -2, 0, 0, 0): "H", (1, 1, -3, -1, 0, 0, 0): "V/m",
}

G_DEFAULT = Rational("9.81") * _m / _s**2  # the value the tables give; used when an answer never states g

ORDER = {"ok": 0, "info": 1, "unknown": 2, "warn": 3, "error": 4}
HINT = "Not checked: write units after a space ($12\\ \\mathrm{N}$) or as text, so they are not read as symbols."


# ---------------------------------------------------------------- units in the LaTeX

def _one_unit(name):
    if name in UNITS:
        return UNITS[name]
    if len(name) > 1 and name[0] in PREFIX and name[1:] in UNITS and name[1:] not in NO_PREFIX:
        return UNITS[name[1:]] * Rational(10) ** PREFIX[name[0]]
    return None


def resolve_run(run):
    """A run of letters as one unit or two written together ("Nm", "kWh", "Js"). None if it is not units."""
    u = _one_unit(run)
    if u is not None:
        return u
    for i in range(len(run) - 1, 0, -1):
        a, b = _one_unit(run[:i]), _one_unit(run[i:])
        if a is not None and b is not None:
            return a * b
    return None


_SPACE = r"(?:\\[ ,;:!]|~|\s)"
_EXP = re.compile(r"\^(?:\{\s*(-?\d+)\s*\}|(-?\d))")
_ATOM = re.compile(r"⟦(\d+)⟧|\\Omega|\\mu(?![a-zA-Z])\s*([A-Za-z]+)|([A-Za-zµμΩ]+)")
_SEP = re.compile(r"(?:%s)*(/|\\cdot|·|\*)?(?:%s)*" % (_SPACE, _SPACE))
_NUMBER = re.compile(r"\d+(?:(?:\{,\}|[.,])\d+)?")
_SCI = re.compile(r"(?:%s)*(?:\\cdot|\\times|·)(?:%s)*10\^(?:\{\s*-?\d+\s*\}|-?\d)|\^(?:\{\s*-?\d+\s*\}|-?\d)" % (_SPACE, _SPACE))
_CELSIUS = re.compile(r"\\text\{\s*°\s*C\s*\}|\\mathrm\{\s*°\s*C\s*\}|℃|(?:°|\^\{?\\circ\}?)\s*(?:\\text\{C\}|\\mathrm\{C\}|C)(?![a-zA-Z])")
_GROUP = re.compile(r"\\(?:text|mathrm|textrm)\{([^{}]*)\}")


def unit_expression(text, marks=None):
    """The value of a unit expression ("kg m/s^2", "J/kg K": everything after a slash divides). Returns
    (value, length read) or None. marks: the units already found, for ⟦n⟧ atoms."""
    pos, value, dividing, read, any_sep_space = 0, sp.Integer(1), False, 0, False
    while True:
        m = _ATOM.match(text, pos)
        if not m:
            break
        if m.group(1) is not None:
            if marks is None or int(m.group(1)) >= len(marks):
                break
            u = marks[int(m.group(1))][0]
        elif m.group(0) == "\\Omega":
            u = UNITS["Ω"]
        elif m.group(2) is not None:
            u = resolve_run("µ" + m.group(2))
        else:
            u = resolve_run(m.group(3))
        end = m.end()
        if u is None or text[end:end + 1] in ("_", "(", "'"):
            break
        e = _EXP.match(text, end)
        if e:
            u = u ** int(e.group(1) or e.group(2))
            end = e.end()
        value = value / u if dividing else value * u
        read = end
        sep = _SEP.match(text, end)
        if sep.group(1) == "/":
            dividing = True
        pos = sep.end()
    return (value, read) if read else None


def mark_units(raw, loose):
    """Replaces the units in a formula by symbols. Returns (latex, {symbol name: (value, explicit)}).
    loose: letters straight after a number ("12m") are read as units as well (not explicit)."""
    marks = []

    def mark(value, explicit):
        marks.append((value, explicit))
        return "⟦%d⟧" % (len(marks) - 1)

    s = raw.replace("\u00a0", " ")
    s = _CELSIUS.sub(lambda m: mark(_degC, True), s)

    def group(m):
        inner = m.group(1).strip()
        got = unit_expression(inner)
        return mark(got[0], True) if got and got[1] == len(inner) else m.group(0)

    s = _GROUP.sub(group, s)
    # a number with its unit becomes one bracketed quantity, so "12 N / 3,0 kg" divides the quantities
    out, pos = "", 0
    while True:
        m = _NUMBER.search(s, pos)
        if not m:
            break
        start, end = m.start(), m.end()
        before = s[:start].rstrip()
        word = re.search(r"(\\?)[A-Za-z]+$", s[:start])  # a letter right before the number, unless it ends a command (\cdot3)
        if before[-1:] in ("_", "^") or before[-2:] in ("_{", "^{") or s[:start].endswith("⟧") or (word and not word.group(1)):
            out += s[pos:end]
            pos = end
            continue
        sci = _SCI.match(s, end)
        if sci:
            end = sci.end()
        gap = re.match(r"(?:%s)*" % _SPACE, s[end:]).end()
        got = unit_expression(s[end + gap:], marks)
        if not got:
            out += s[pos:end]
            pos = end
            continue
        text = s[end + gap:end + gap + got[1]]
        only_marks = not re.sub(r"⟦\d+⟧|\^\{?-?\d+\}?|%s|/|\\cdot|·|\*" % _SPACE, "", text)
        if not (loose or gap or only_marks):
            out += s[pos:end]
            pos = end
            continue
        out += s[pos:start] + "(" + s[start:end] + " " + mark(got[0], bool(gap) or only_marks) + ")"
        pos = end + gap + got[1]
    out += s[pos:]
    names = {}
    out = re.sub(r"⟦(\d+)⟧", lambda m: " Q_{%d} " % (9000 + int(m.group(1))), out)
    for i, (value, explicit) in enumerate(marks):
        names["Q_{%d}" % (9000 + i)] = (value, explicit)
    return out, names


# ---------------------------------------------------------------- quantities

def _dims(expr):
    """(number, {base: power}) of a quantity, or None when it is not one product of units (a sum of metres and seconds)."""
    try:
        e = sp.powsimp(sp.powdenest(sp.expand_power_base(sp.simplify(expr), force=True), force=True), force=True)
    except Exception:
        return None
    value = e.subs({b: 1 for b in BASE_SET})
    try:
        v = complex(sp.N(value))
    except Exception:
        return None
    if abs(v.imag) > 1e-9 * max(1.0, abs(v.real)) or math.isnan(v.real) or math.isinf(v.real):
        return None
    if v.real == 0:
        return 0.0, None
    unit = sp.powsimp(sp.simplify(e / value), force=True)
    powers = {}
    for base, p in unit.as_powers_dict().items():
        if base == 1:
            continue
        if base not in BASE_SET or not p.is_Rational:
            return None
        powers[base] = p
    return v.real, powers


def unit_tex(powers):
    if not powers:
        return "1"
    key = tuple(powers.get(BASE[n], 0) for n in BASE_NAMES[:7])
    if not powers.get(_degC) and key in NAMED:
        return "\\mathrm{%s}" % NAMED[key]
    label = {"degC": "{}^{\\circ}C"}
    top = ["%s%s" % (label.get(n, n), "" if powers[BASE[n]] == 1 else "^{%s}" % powers[BASE[n]]) for n in BASE_NAMES if powers.get(BASE[n], 0) > 0]
    bottom = ["%s%s" % (label.get(n, n), "" if powers[BASE[n]] == -1 else "^{%s}" % -powers[BASE[n]]) for n in BASE_NAMES if powers.get(BASE[n], 0) < 0]
    t = "\\,".join(top) or "1"
    return "\\mathrm{%s}" % (t + ("/" + ("(%s)" % "\\,".join(bottom) if len(bottom) > 1 else bottom[0]) if bottom else ""))


def _fmt(x):
    return ("%.4g" % x).replace("e-0", "e-").replace("e+0", "e").replace("e+", "e")


_LITERAL = re.compile(r"(-?\d+(?:\.(\d+))?)(?:\\cdot10\^\{?(-?\d+)\}?)?")


def last_place(side_tex):
    """The value of the last written digit of a side that is one number ("15.3" -> 0.1, "1.20\\cdot10^3" -> 10),
    in the units as written. None for a computation."""
    t = re.sub(r"Q_\{\d+\}\s*(?:\^(?:\{-?\d+\}|-?\d))?", "", side_tex)
    t = re.sub(r"\\frac\s*\{[\s\\cdot]*\}\s*\{[\s\\cdot]*\}|[()/\s]", "", t)  # the units are gone: so are their fractions
    t = re.sub(r"(?:\\cdot)+$", "", t)
    m = _LITERAL.fullmatch(t)
    if not m:
        return None
    digits = len(m.group(2) or "")
    if not digits:
        whole = m.group(1).lstrip("-")
        zeros = len(whole) - len(whole.rstrip("0")) if len(whole) > 1 else 0
        place = 10.0 ** zeros
    else:
        place = 10.0 ** -digits
    return place * 10.0 ** int(m.group(3) or 0)


def close(a, b, place, rel=2e-3):
    """Whether a and b agree as far as they are written: b is a rounded to its last written digit (with a little
    room for a value that was rounded on the way), or they differ by less than rel."""
    d = abs(a - b)
    if d <= rel * max(abs(a), abs(b)) or d <= 1e-12:
        return True
    return place is not None and d <= place * 0.6


class Side:
    def __init__(self, tex, expr, names):
        self.tex = tex
        self.raw = expr
        marks = {s: names[str(s)] for s in expr.free_symbols if str(s) in names}
        self.explicit = all(e for _, e in marks.values())
        self.has_units = bool(marks)
        self.expr = expr.subs({s: v for s, (v, _) in marks.items()})   # in base units
        self.plain = expr.subs({s: 1 for s in marks})                   # the numbers as written
        self.symbols = sorted(self.expr.free_symbols - BASE_SET, key=str)
        self.quantity = not self.symbols
        self.lone = expr.is_Symbol and not marks


class Physics:
    """What the lines of one answer have given so far: values ("m = 3,0 kg") and formulas ("a = F/m")."""

    def __init__(self):
        self.given = {}
        self.formula = {}

    def resolve(self, expr, depth=0):
        """expr with the given values put in (and formulas for symbols that have one). Returns (expr, assumed g)."""
        assumed = False
        for _ in range(4):
            syms = expr.free_symbols - BASE_SET
            if not syms:
                break
            sub = {}
            for s in syms:
                if s in self.given:
                    sub[s] = self.given[s]
                elif s in self.formula and depth < 3:
                    sub[s] = self.formula[s]
                elif str(s) == "g":
                    sub[s] = G_DEFAULT
                    assumed = True
            if not sub:
                break
            expr = expr.subs(sub)
            depth += 1
        return expr, assumed

    # ---- one "=" between two quantities
    def compare(self, a, b, a_side, b_side, approx, how=None):
        """a, b: quantities in base units. how: None (as written), ("given", assumed_g) when given values were put
        in, ("formula", text, assumed_g) when a came from the formula of the symbol."""
        da, db = _dims(a), _dims(b)
        if da is None or db is None:
            return "unknown", "Could not work out the units of this line (are different units added together?)."
        (va, pa), (vb, pb) = da, db
        if pa is None or pb is None:  # one side is zero
            return ("ok", "") if abs(va - vb) < 1e-12 else ("error", "One side is zero, the other is not.")
        g = " (with $g = 9.81\\ \\mathrm{m/s^2}$)" if how and how[-1] else ""
        source = "" if not how else " with the given values" if how[0] == "given" else " from $%s$" % how[1]
        explicit = a_side.explicit and b_side.explicit
        kelvin = lambda p: {(_K if k == _degC else k): v for k, v in p.items() if v}  # noqa: E731
        place = last_place(b_side.tex)
        ref_side, ref_value = b_side, vb
        if place is None and not how and last_place(a_side.tex) is not None:
            place, ref_side, ref_value = last_place(a_side.tex), a_side, va
        if kelvin(pa) != kelvin(pb):
            if not pa or not pb:
                # one side has no unit at all: the numbers are compared as they are written
                wa = _dims(a_side.plain) if a_side.quantity and not how else da
                wb = _dims(b_side.plain) if b_side.quantity else db
                if wa and wb and (close(wa[0], wb[0], place) or close(va, vb, None)):
                    return "ok", "The numbers agree%s%s (the unit is written on one side only)." % (source, g)
                return "warn", "The numbers do not agree%s%s: about $%s$ and $%s$." % (source, g, _fmt(wa[0] if wa else va), _fmt(wb[0] if wb else vb))
            if not explicit:
                return "unknown", HINT
            if how and how[0] == "formula":
                return "error", "Units do not match: $%s$ gives $%s$, this line says $%s$." % (how[1], unit_tex(pa), unit_tex(pb))
            return "error", "Units do not match%s: the left side is $%s$, the right side $%s$." % (source, unit_tex(pa), unit_tex(pb))
        # the tolerance and the numbers shown are in the units of the side they were read from
        w = _dims(ref_side.plain) if ref_side.quantity else None
        scale = (ref_value / w[0]) if w and w[0] else 1.0
        tol = place * abs(scale) if place is not None else None
        other_place = last_place(a_side.tex) if ref_side is b_side and not how else None
        if tol is not None and other_place is not None and va:
            # the left side is a rounded number too ("10,4 m/s = 37,6 km/h"): its rounding carries over
            wa = _dims(a_side.plain)
            tol += abs(vb) * other_place / abs(wa[0]) if wa and wa[0] else 0.0
        if close(va, vb, tol, 1e-2 if how else 2e-3):
            if how and how[0] == "formula":
                return "ok", "Follows from $%s$ and the given values%s." % (how[1], g)
            return "ok", ("Value and unit agree%s%s ($%s$)." % (source, g, unit_tex(pb))) if pb else ("The numbers agree%s%s." % (source, g))
        # 20 °C = 293 K
        if pa != pb and len(pa) == 1 and list(kelvin(pa).values()) == [1]:
            ca, cb = (va + 273.15 if _degC in pa else va), (vb + 273.15 if _degC in pb else vb)
            if close(ca, cb, place or 1.0):
                return "ok", "The temperatures agree."
        other = (va if ref_side is b_side else vb) / scale
        mine = (vb if ref_side is b_side else va) / scale
        status = "warn" if how or not explicit or approx else "error"
        lead = "The unit is right, but the value is not" if pb else "The numbers do not agree"
        if how and how[0] == "formula":
            return status, "%s: $%s$ and the given values%s give about $%s$, not $%s$." % (lead, how[1], g, _fmt(other), _fmt(mine))
        return status, "%s%s%s: it comes to about $%s$, not $%s$." % (lead, source, g, _fmt(other), _fmt(mine))

    # ---- one line: e0 = e1 = e2 ...
    def line(self, sides, rels, names, is_identity, latex):
        """Returns (status, message) or None when the ordinary checks should read the line."""
        has_marks = bool(names)
        quantities = [s for s in sides if s.quantity]
        symbolic = [s for s in sides if not s.quantity]
        first = sides[0]
        defines = first.lone and len(sides) >= 2
        if not quantities and not has_marks:
            # a formula: remembered, and read by the ordinary checks
            if defines and len(sides) == 2:
                self.formula[first.raw] = sides[1].expr
            return None
        if not has_marks and symbolic:
            if len(sides) == 2 and not defines:
                return None  # "2x = 6": an equation to solve
            if len(sides) == 2 and defines:
                self.given[first.raw] = sides[1].expr  # "x = 3": a solution or a given value; the ordinary checks compare it
                return None
        worst, msgs, skipped, verified = "ok", [], [], 0

        def note(status, msg):
            nonlocal worst, verified
            verified += status == "ok"
            if ORDER[status] > ORDER[worst]:
                worst = status
            if msg and msg not in msgs:
                msgs.append(msg)

        for i, rel in enumerate(rels):
            a, b = sides[i], sides[i + 1]
            approx = rel != "="
            if i == 0 and defines:
                continue  # "v = ...": what v is called; its value is checked below
            if a.quantity and b.quantity:
                note(*self.compare(a.expr, b.expr, a, b, approx))
                continue
            ra, ga = self.resolve(a.expr)
            rb, gb = self.resolve(b.expr)
            left = sorted((ra.free_symbols | rb.free_symbols) - BASE_SET, key=str)
            if not left:
                note(*self.compare(ra, rb, a, b, approx, ("given", ga or gb)))
            elif not a.quantity and not b.quantity and not a.has_units and not b.has_units:
                ident = is_identity(a.expr, b.expr)
                if ident is True:
                    verified += 1
                elif ident is False:
                    note("error", "$%s$ and $%s$ are not equal as expressions." % (latex(a.raw), latex(b.raw)))
                else:
                    note("unknown", "Could not verify $%s = %s$." % (latex(a.raw), latex(b.raw)))
            else:
                skipped.append("Values put in; not checked here (no value given for $%s$)." % ", ".join(latex(x) for x in left))
        if defines:
            x = first.raw
            result = quantities[-1] if quantities else None
            if len(sides) > 2 and not sides[1].quantity and not sides[1].has_units:
                self.formula[x] = sides[1].expr
            if result is not None:
                if x in self.formula and len(sides) == 2:
                    # "v = 15,3 m/s" after "v = sqrt(2gh)": the value has to follow from the formula
                    r, g = self.resolve(self.formula[x])
                    if not (r.free_symbols - BASE_SET):
                        text = "%s = %s" % (latex(x), latex(self.formula[x]))
                        note(*self.compare(r, result.expr, result, result, rels[0] != "=", ("formula", text, g)))
                if result.explicit:
                    self.given[x] = result.expr
                if not msgs and not verified and not skipped and len(sides) == 2:
                    return "info", "A value for $%s$." % latex(x)
        if not verified and not msgs and not skipped:
            return None
        if not verified and worst == "ok":
            worst = "info"
        if not msgs:
            msgs = skipped
        return worst, " ".join(m for m in msgs if m) or "All equalities in this line hold."
