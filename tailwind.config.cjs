// Tailwind scans these files for class names. Keep class names whole in the code
// (e.g. "bg-rose-500", not `bg-${color}-500`) so they are found.
module.exports = {
    content: ["./index.html", "./js/**/*.js"],
    theme: { extend: {} },
    plugins: [],
};
