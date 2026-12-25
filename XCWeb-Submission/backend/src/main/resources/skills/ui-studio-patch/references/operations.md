### xc-ui-patch 六种原子操作 Schema（Level 3 按需加载）
1. `set_style`: `{"op":"set_style","selector":"#hero-cta","xcNodeId":"n_12","media":"可选如 (max-width: 768px)","styles":{"padding":"14px 28px","border-radius":"14px"}}`
2. `set_attr`: `{"op":"set_attr","selector":"button.cta","xcNodeId":"n_12","attr":"aria-label","value":"立即体验"}`（`value: null` 移除属性）
3. `toggle_class`: `{"op":"toggle_class","selector":".card","xcNodeId":"n_8","addClasses":["glass-card"],"removeClasses":["flat-box"]}`
4. `update_text`: `{"op":"update_text","selector":"h1.title","xcNodeId":"n_3","text":"新一代智能工作台"}`
5. `replace_fragment`: `{"op":"replace_fragment","selector":".badge-row","xcNodeId":"n_9","html":"<div class=\"badge-row\">...</div>"}`（严禁 script/on*/javascript:）
6. `append_css`: `{"op":"append_css","cssText":".cta-btn:hover { transform: translateY(-2px); }"}`
