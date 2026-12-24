/* Активная вкладка всегда попадает в видимую часть прокручиваемой ленты. */
(function () {
  function revealActiveTab() {
    var nav = document.querySelector(".topbar .topnav");
    if (!nav) return;
    var active = nav.querySelector("a[aria-current=\"page\"]");
    if (!active) return;
    if (nav.scrollWidth > nav.clientWidth + 1) {
      var target = active.offsetLeft - Math.max(0, (nav.clientWidth - active.offsetWidth) / 2);
      nav.scrollLeft = Math.max(0, target);
    }
  }
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", revealActiveTab);
  else revealActiveTab();
  window.addEventListener("resize", revealActiveTab);
})();
