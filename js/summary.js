// The one-line summary in the banner at the top of the page.
//
// It only gives a green all-clear when every vendor was checked. If some couldn't be, it says
// how many were and names the rest.

const names = list => list.map(r => r.name).join(", ");

// results: what evaluate() returns for each vendor. isStale(result): whether its data is old.
// Returns { color, icon, text, notes }.
export function summarize(results, isStale = () => false) {
    const issues = results.filter(r => r.rank >= 2).sort((a, b) => b.rank - a.rank);
    const maint = results.filter(r => r.rank === 1);
    const errors = results.filter(r => r.rank < 0);
    const operational = results.filter(r => r.rank === 0);
    const stale = results.filter(r => r.rank >= 0 && isStale(r));
    const notes = [];
    let color, icon, text;

    if (issues.length) {
        const major = issues[0].rank >= 4;
        color = major ? "rose" : "amber";
        icon = major ? "⛔" : "⚠️";
        text = `${issues.length} vendor${issues.length > 1 ? "s" : ""} reporting issues: ${names(issues)}`;
        if (errors.length) notes.push(`couldn't check ${names(errors)}`);
    } else if (errors.length === results.length) {
        color = "slate"; icon = "❔";
        text = "Vendor status couldn't be checked";
    } else if (errors.length) {
        color = "slate"; icon = "❔";
        text = `${operational.length} operational, ${errors.length} couldn't be checked: ${names(errors)}`;
        if (maint.length) notes.push(`maintenance or notices at ${names(maint)}`);
    } else if (maint.length) {
        color = "blue"; icon = "🛠️";
        text = `All systems operational · maintenance or notices at ${names(maint)}`;
    } else {
        color = "emerald"; icon = "✅";
        text = "All systems operational";
    }
    if (stale.length) {
        const all = stale.length > 1 && stale.length === results.length - errors.length;
        notes.push(`showing old data for ${all ? (errors.length ? "the rest" : "all vendors") : names(stale)}`);
    }
    return { color, icon, text, notes };
}
