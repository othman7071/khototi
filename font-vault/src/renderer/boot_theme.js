/**
 * Synchronous pre-paint boot script (loaded inside <head> before styles.css).
 * Eliminates dark/light flash and User/Dev toolbar shift before first frame renders.
 */
(function () {
    try {
        var params = new URLSearchParams(window.location.search || "");
        var qTheme = params.get("theme");
        var qMode = params.get("mode");
        var savedTheme = qTheme || window.localStorage.getItem("afv_theme") || "light";
        var savedMode = qMode || window.localStorage.getItem("afv_mode") || "user";
        document.documentElement.setAttribute("data-theme", savedTheme === "light" ? "light" : "dark");
        document.documentElement.setAttribute("data-mode", savedMode === "developer" ? "developer" : "user");
    } catch (_) {}
})();
