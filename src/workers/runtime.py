# The Python half of the notebook: loads tables, runs cells, and turns whatever
# a cell produces into something the page can show. Runs inside Pyodide.
#
# Cells run in their own namespace (_u). In a shared one, a cell that wrote
# `json = ...` or `tables = ...` broke the notebook itself.
import ast
import contextlib
import datetime as _dt
import decimal
import io
import json
import traceback
import warnings

try:
    import numpy as np
    import pandas as pd
    # print(df) is a check people make by eye, so show the columns.
    pd.set_option("display.max_columns", 40, "display.width", 200)
except ImportError:
    np = pd = None

# plt.show() is in every example an assistant writes. Charts are shown anyway.
warnings.filterwarnings("ignore", message=".*non-interactive.*")

_u = {}
_src = {}  # name -> (headers, columns, indexes of the date columns), as loaded
_frames = {}  # name -> DataFrame as loaded; cells get a copy
_shown = []  # what display() has shown in the running cell


class _Tables(dict):
    """tables["name"] as a list of dicts, built when first asked for: with
    pandas loaded most notebooks never do, and it is by far the bulkiest form."""

    def __getitem__(self, name):
        rows = dict.__getitem__(self, name)
        if rows is None:
            headers, columns, _ = _src[name]
            rows = [dict(zip(headers, r)) for r in zip(*columns)]
            dict.__setitem__(self, name, rows)
        return rows

    def get(self, name, default=None):
        return self[name] if name in self else default

    def values(self):
        return [self[k] for k in self]

    def items(self):
        return [(k, self[k]) for k in self]


def _put(name):
    """(Re)place a table in the user's namespace, exactly as it was loaded."""
    dict.__setitem__(_u["tables"], name, None)
    if pd is not None:
        # Copy-on-write: this costs nothing until a cell changes a column.
        _u["df_" + name] = _frames[name].copy(deep=False)


def _xt_register(name, payload):
    headers, columns, dates = json.loads(payload)
    _src[name] = (headers, columns, dates)
    if pd is not None:
        _frames[name] = pd.DataFrame({
            h: pd.to_datetime(pd.Series(c, dtype="str"), format="ISO8601") if i in dates else pd.Series(c, dtype=None if any(v is not None for v in c) else "object")
            for i, (h, c) in enumerate(zip(headers, columns))
        })
    _put(name)
    return len(columns[0]) if columns else 0


def _xt_drop(name):
    for d in (_src, _frames):
        d.pop(name, None)
    _u["tables"].pop(name, None)
    _u.pop("df_" + name, None)


def _xt_reset():
    """Back to the files as loaded, with nothing left over from earlier runs."""
    _u.clear()
    _u.update({"__name__": "__main__", "tables": _Tables(), "display": _display})
    if pd is not None:
        _u["pd"] = pd
        _u["np"] = np
    for name in _src:
        _put(name)


# ---- turning values into results --------------------------------------------

# Past 15 digits a figure is an identifier, and Excel would round its tail.
_MAX_INT = 10 ** 15


def _time_text(v):
    s = v.isoformat(sep=" ") if isinstance(v, _dt.datetime) else v.isoformat()
    return s[:-9] if s.endswith(" 00:00:00") else s


def _cell(v):
    """One value as the page can carry it: text, number, true/false or blank."""
    if v is None or isinstance(v, (bool, str)):
        return v
    if pd is not None:
        if v is pd.NaT or v is pd.NA:
            return None
        if isinstance(v, np.datetime64):
            return _cell(pd.Timestamp(v))
        if isinstance(v, np.timedelta64):
            return _cell(pd.Timedelta(v))
        if isinstance(v, np.generic):
            return _cell(v.item())
    if isinstance(v, int):
        return v if abs(v) < _MAX_INT else str(v)
    if isinstance(v, decimal.Decimal):
        v = float(v)
    if isinstance(v, float):
        if v != v:
            return None
        # A division by zero must be seen, not shown as a blank.
        return v if abs(v) != float("inf") else ("inf" if v > 0 else "-inf")
    if isinstance(v, (_dt.date, _dt.time)):
        return _time_text(v)
    if isinstance(v, _dt.timedelta):
        return str(v).removesuffix(", 0:00:00").removesuffix(" 00:00:00")  # "45 days"
    return str(v)


def _column(s):
    """A whole pandas column, the quick way where there is one."""
    if s.dtype.kind == "M" and getattr(s.dtype, "tz", None) is None:
        whole_days = (s.dropna() == s.dropna().dt.normalize()).all()
        text = s.dt.strftime("%Y-%m-%d" if whole_days else "%Y-%m-%d %H:%M:%S")
        return [None if v != v else v for v in text.astype(object).tolist()]
    if s.dtype.kind == "b" and isinstance(s.dtype, np.dtype):
        return s.tolist()
    return [_cell(v) for v in s.tolist()]


def _label(c):
    if isinstance(c, tuple):  # pivot tables name a column by several levels
        return " ".join(t for t in (str(_cell(x)) for x in c) if t and t != "None")
    return str(_cell(c))


def _table(headers, columns):
    seen, names = set(), []
    for h in headers:
        name, n = h, 2
        while name in seen:
            name, n = "%s (%d)" % (h, n), n + 1
        seen.add(name)
        names.append(name)
    return {"type": "table", "headers": names, "rows": [list(r) for r in zip(*columns)]}


def _to_table(r):
    if pd is not None:
        if isinstance(r, np.ndarray) and r.ndim <= 2 and r.ndim > 0:
            r = pd.DataFrame(r, columns=["Value"] if r.ndim == 1 else ["Column %d" % (i + 1) for i in range(r.shape[1])])
        elif isinstance(r, (pd.Index, pd.api.extensions.ExtensionArray)) and not isinstance(r, pd.MultiIndex):
            r = pd.DataFrame({"Value": list(r)})
        if isinstance(r, pd.Series):
            # groupby("Vendor")["Vendor"].count(): one name for two columns.
            name = "Value" if r.name is None or r.name in r.index.names else r.name
            r = r.to_frame(name)
        if isinstance(r, pd.DataFrame):
            headers, columns = [], []
            if not r.index.equals(pd.RangeIndex(len(r))):
                for i in range(r.index.nlevels):
                    n = r.index.names[i]
                    headers.append(_label(n) if n is not None else "index" if r.index.nlevels == 1 else "level_%d" % i)
                    columns.append(_column(r.index.get_level_values(i).to_series()))
            for i, c in enumerate(r.columns):
                headers.append(_label(c))
                columns.append(_column(r.iloc[:, i]))
            return _table(headers, columns)
    # Plain Python shapes that are really tables. Without this, a result like
    # [{"Dept": "Fin", "Total": 1650}, ...] prints as one long line of repr —
    # unreadable, and impossible to export to a spreadsheet.
    # An empty result is still a table — one with no rows. Printing "[]" reads
    # as a failure; "No rows" reads as the answer, which it often is.
    if isinstance(r, (list, tuple, dict)) and not r:
        return _table([], [])
    if isinstance(r, (list, tuple)):
        if all(isinstance(x, dict) for x in r):
            keys = list(dict.fromkeys(k for x in r for k in x))
            return _table([_label(k) for k in keys], [[_cell(x.get(k)) for x in r] for k in keys])
        if all(isinstance(x, (list, tuple)) for x in r) and len(set(len(x) for x in r)) == 1 and r[0]:
            return _table(["Column %d" % (i + 1) for i in range(len(r[0]))], [[_cell(v) for v in c] for c in zip(*r)])
        if len(r) > 10 and all(not isinstance(x, (list, tuple, dict, set)) for x in r):
            return _table(["Value"], [[_cell(v) for v in r]])
    if isinstance(r, dict) and all(not isinstance(v, (list, tuple, dict, set)) for v in r.values()):
        return _table(["Key", "Value"], [[_label(k) for k in r], [_cell(v) for v in r.values()]])
    return None


def _is_chart_part(v):
    """df.plot() hands back its axes. The chart is the result, not their repr."""
    if isinstance(v, (list, tuple)) or (np is not None and isinstance(v, np.ndarray) and v.dtype == object):
        flat = list(v.flat) if hasattr(v, "flat") else list(v)
        return bool(flat) and all(_is_chart_part(x) for x in flat)
    return type(v).__module__.split(".")[0] == "matplotlib"


def _output(v):
    t = _to_table(v)
    if t is not None:
        return t
    if isinstance(v, (_dt.date, _dt.time, _dt.timedelta)):
        return {"type": "text", "text": _cell(v) or "blank"}
    return {"type": "text", "text": repr(_plain(v))}


def _plain(v):
    """np.float64(1650.5) → 1650.5, also inside "total, count"."""
    if pd is not None and isinstance(v, np.generic):
        return v.item()
    if type(v) in (tuple, list):
        return type(v)(_plain(x) for x in v)
    return v


def _display(*values, **_):
    """Jupyter's display(), which assistants use freely."""
    _shown.extend(_output(v) for v in values if not _is_chart_part(v))


def _figures():
    try:
        import matplotlib.pyplot as plt
    except ImportError:
        return []
    import base64
    out = []
    for num in plt.get_fignums():
        buf = io.BytesIO()
        plt.figure(num).savefig(buf, format="png", dpi=110, bbox_inches="tight")
        out.append({"type": "image", "png": base64.b64encode(buf.getvalue()).decode()})
    plt.close("all")
    return out


def _xt_run_cell(code):
    _shown.clear()
    printed = io.StringIO()
    result = {"ok": True}
    value = None
    with contextlib.redirect_stdout(printed), contextlib.redirect_stderr(printed):
        try:
            tree = ast.parse(code)
            last = None
            if tree.body and isinstance(tree.body[-1], ast.Expr):
                last = ast.Expression(tree.body.pop().value)
            exec(compile(tree, "<cell>", "exec"), _u)
            if last is not None:
                value = eval(compile(last, "<cell>", "eval"), _u)
        except BaseException as exc:
            # Trim runner frames: keep from the <cell> frame onward when present.
            lines = traceback.format_exc().splitlines()
            idx = next((i for i, l in enumerate(lines) if "<cell>" in l), 1)
            result = {"ok": False, "error": "\n".join([lines[0]] + lines[idx:]), "etype": type(exc).__name__}
        outputs = _shown + _figures()
        if value is not None and not _is_chart_part(value):
            outputs.append(_output(value))
    return json.dumps({**result, "outputs": outputs, "stdout": printed.getvalue()})


# Names that are working parts of a loop or comprehension rather than results.
# "for r in rows" leaves r bound to the last row, and the inspector showed it
# beside the totals as though it were one of them. Nobody wrote "r" to look at
# it later, and burying the two results a user cares about among six leftovers
# is what made the panel feel like it was reporting on the code, not the data.
_SCRATCH = {
    "i", "j", "k", "n", "m", "r", "c", "t", "x", "y", "z", "v", "e", "f", "s",
    "row", "col", "idx", "item", "key", "val", "tmp", "temp",
}


def _xt_vars():
    """Everything the user created, for the variable inspector."""
    out = []
    for k, v in list(_u.items()):
        if k.startswith("_") or k == "tables" or k in _SCRATCH:
            continue
        if callable(v) or type(v).__name__ == "module":
            continue
        if pd is not None and isinstance(v, pd.DataFrame):
            out.append({
                "name": k,
                "type": "table",
                "detail": "{:,} rows x {} columns".format(len(v), len(v.columns)),
                "columns": [str(c) for c in v.columns][:80],
            })
            continue
        if pd is not None and isinstance(v, pd.Series):
            out.append({"name": k, "type": "column", "detail": "{:,} values".format(len(v))})
            continue
        t = type(v).__name__
        try:
            detail = "{:,} items".format(len(v)) if t in ("list", "dict", "tuple", "set") else repr(v)
        except Exception:
            detail = t
        out.append({"name": k, "type": t, "detail": detail[:120]})
    # Tables first: they are what most steps produce and what the next step
    # needs, so they should not be sorted in among a handful of counters.
    return json.dumps(sorted(out, key=lambda d: (0 if d["type"] == "table" else 1, d["name"])))


_xt_reset()
