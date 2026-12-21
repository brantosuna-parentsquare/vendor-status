// "Back to top" button: hidden near the top of the page, shown once you scroll down.
// Clicking it scrolls to the top (instantly if the system asks for reduced motion) and
// moves keyboard focus to the page heading so Tab starts from the top again.

export const SHOW_AFTER_PX = 400;

export function shouldShow(scrollY, threshold = SHOW_AFTER_PX) {
    return scrollY > threshold;
}

export function initBackToTop(button, { focusTarget } = {}) {
    if (!button) return;

    let ticking = false;
    const update = () => {
        ticking = false;
        button.hidden = !shouldShow(window.scrollY);
    };
    window.addEventListener("scroll", () => {
        if (ticking) return;
        ticking = true;
        requestAnimationFrame(update);
    }, { passive: true });
    update();

    button.addEventListener("click", () => {
        const reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        window.scrollTo({ top: 0, behavior: reduce ? "auto" : "smooth" });
        if (focusTarget) {
            if (!focusTarget.hasAttribute("tabindex")) focusTarget.setAttribute("tabindex", "-1");
            focusTarget.focus({ preventScroll: true });
        }
    });
}
