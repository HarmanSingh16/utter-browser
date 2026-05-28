function createSidebar(container) {
  const sidebar = document.createElement('div')
  sidebar.className = 'sidebar'
  sidebar.innerHTML = `
    <div class="sidebar-header">
      <h2>Agent</h2>
      <button type="button" class="close-sidebar" title="Close sidebar">×</button>
    </div>
  `
  return sidebar
}

function initSidebar() {
  return {
    show: () => {},
    hide: () => {},
    addLogEntry: () => {}
  }
}

if (typeof module !== 'undefined' && module.exports) {
  module.exports = { createSidebar, initSidebar }
}