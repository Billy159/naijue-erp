export const productCss = `
:host{display:block;width:100%;min-width:0;font:13px Arial,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ca-ink);--arcoblue-6:var(--ca-primary-rgb);--primary-6:var(--ca-primary-rgb);--color-text-1:var(--ca-ink);--color-text-2:var(--ca-ink-2);--color-border-2:var(--ca-control-border)}
#root{width:100%;min-width:0}
#portal{position:fixed;inset:0;z-index:1600;pointer-events:none}
#portal>*{pointer-events:auto}
.arco-select{display:block;width:100%;font-size:13px}
.arco-select .arco-select-view{height:32px;min-height:32px;max-height:32px;overflow:hidden;border:1px solid transparent;border-radius:var(--ca-radius-control);background:var(--ca-surface-muted);box-shadow:none}
.arco-select:hover .arco-select-view{border-color:transparent;background:var(--ca-surface-muted)}
.arco-select.arco-select-focused .arco-select-view{border-color:var(--ca-control-focus-border);background:var(--ca-surface-muted);box-shadow:none}
.arco-select.arco-select-focused:not(.inv-has-tags) .arco-select-view{background:var(--ca-surface)}
.arco-select .arco-input-tag,.arco-select .arco-input-tag:hover,.arco-select .arco-input-tag.arco-input-tag-focus{background:transparent!important}
.arco-select .arco-input-tag-view,.arco-select .arco-input-tag-inner{min-width:0}
.arco-select .arco-input-tag-inner{flex-wrap:nowrap;white-space:nowrap}
.arco-select .arco-input-tag .arco-input-tag-tag,
.arco-select.arco-select-focused .arco-input-tag .arco-input-tag-tag{height:23px;line-height:23px;max-width:none;flex:none;white-space:nowrap;background:var(--ca-surface);color:var(--ca-ink);border:0;border-radius:3px;box-shadow:none}
.arco-select .arco-tag-content{overflow:visible;text-overflow:clip;white-space:nowrap}
.arco-select .inv-tag{display:inline-flex;align-items:center;gap:2px;height:23px;max-width:none;padding:0 4px 0 7px;border:0;border-radius:3px;background:var(--ca-surface);color:var(--ca-ink);white-space:nowrap}
.inv-tag-copy{border:0;padding:0;background:transparent;color:inherit;font:inherit;line-height:21px;cursor:copy;white-space:nowrap}
.inv-tag-copy:focus-visible{outline:1px solid var(--ca-control-focus-border);outline-offset:1px}
.arco-select .inv-tag .arco-tag-close-icon{margin-left:0}
.arco-select .arco-tag-close-icon,.arco-select .arco-icon-hover{color:var(--ca-ink-2)}
.arco-select .arco-input-tag .arco-input-tag-tag:has(.inv-count),
.arco-select.arco-select-focused .arco-input-tag .arco-input-tag-tag:has(.inv-count){padding-inline:3px;border:0;background:transparent}
.inv-count{white-space:nowrap;color:var(--ca-ink-2);font-size:12px}
.arco-select-view input{font-size:13px;min-width:42px;background:transparent}
.arco-select-view .arco-select-view-suffix{flex:none}
.arco-trigger-popup{max-width:calc(100vw - 24px)}
.arco-select-popup{padding:0;border:1px solid var(--ca-popover-border);border-radius:var(--ca-radius-card);box-shadow:var(--ca-shadow-float);background:var(--ca-popover-bg)}
.arco-select-popup:has(.inv-menu-grid){border:0;box-shadow:none;background:transparent}
.arco-select-popup-inner{max-height:320px;overflow:auto;padding:4px!important}
.arco-select-option{display:flex;align-items:center;min-height:36px;padding:4px 8px!important;color:var(--ca-ink)!important;background:var(--ca-popover-bg);font-size:13px}
.arco-select-option-selected{background:var(--ca-surface-subtle)!important;color:var(--ca-ink)!important}
.arco-select-option-hover{background:var(--ca-popover-hover)!important;color:var(--ca-ink)!important}
.arco-select-option-disabled{background:var(--ca-popover-bg)!important;color:var(--ca-disabled-ink)!important}
.arco-select-option-content{width:100%;min-width:0}
.inv-menu-grid{display:grid;grid-template-columns:var(--inv-list-width) minmax(0,1fr);gap:8px;align-items:start;min-height:0}
.inv-menu-grid-empty{display:block;min-height:0}
.inv-menu-list{min-width:0;min-height:0;overflow:hidden;border:1px solid var(--ca-popover-border);border-radius:var(--ca-radius-card);box-shadow:var(--ca-shadow-float);background:var(--ca-popover-bg)}
.inv-result-heading{display:grid;grid-template-columns:170px minmax(0,1fr);gap:10px;align-items:center;min-height:28px;padding:4px 12px;border-bottom:1px solid var(--ca-line);color:var(--ca-ink-2);font-size:12px;font-weight:400}
.inv-menu-list .arco-select-popup-inner{box-sizing:border-box;max-height:306px;overflow-y:auto;padding:2px 4px!important;scrollbar-gutter:stable}
.inv-menu-list .arco-select-option-wrapper{display:flex;align-items:center;min-height:30px;max-height:30px;margin:0;padding:0}
.inv-menu-list .arco-select-checkbox{display:none}
.inv-menu-list .arco-select-option{box-sizing:border-box;flex:1;height:30px;min-height:30px;padding:4px 8px!important}
.inv-option-row{display:flex;gap:10px;align-items:center;width:100%;min-width:0;color:var(--ca-ink)}
.inv-option-code{flex:none;width:170px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:400;color:var(--ca-ink);font-variant-numeric:tabular-nums}
.inv-option-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:13px;font-weight:400;color:var(--ca-ink-2)}
.inv-preview{box-sizing:border-box;min-width:0;padding:8px 10px;background:var(--ca-surface-subtle);border-radius:var(--ca-radius-card);box-shadow:var(--ca-shadow-float);color:var(--ca-ink)}
.inv-preview-title{margin-bottom:6px;font-size:13px;line-height:18px;font-weight:600;color:var(--ca-ink-2)}
.inv-photo-grid{display:grid;grid-template-columns:repeat(8,minmax(0,1fr));gap:6px 4px;align-items:start;margin-bottom:10px}
.inv-photo-item{display:block;min-width:0;cursor:zoom-in;outline:none}
.inv-photo-tile{box-sizing:border-box;display:block;width:100%;aspect-ratio:1;padding:2px;border-radius:3px;background:var(--ca-surface);overflow:hidden}
.inv-photo-item:hover .inv-photo-tile,.inv-photo-item:focus-visible .inv-photo-tile{box-shadow:inset 0 0 0 1px var(--ca-control-focus-border)}
.inv-photo-tile .arco-image{display:block!important;width:100%!important;height:100%!important;background:var(--ca-surface)}
.inv-photo-tile .arco-image-img{width:100%!important;height:100%!important;object-fit:cover;object-position:center 35%}
.inv-photo-label{display:block;overflow:hidden;margin-top:3px;text-align:center;text-overflow:ellipsis;white-space:nowrap;font-size:12px;line-height:16px;color:var(--ca-ink-2)}
.inv-photo-zoom .arco-popover-inner{padding:8px}
.inv-photo-zoom-content .arco-image{display:block;background:var(--ca-surface-muted)}
.inv-photo-zoom-content .arco-image-img{width:100%!important;height:100%!important;object-fit:contain}
.inv-photo-zoom-label{display:block;margin-top:5px;text-align:center;color:var(--ca-ink);font-size:12px}
.inv-preview-info{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:5px 10px;font-size:14px;line-height:20px}
.inv-preview-field{min-width:0;overflow-wrap:anywhere}
.inv-preview-field small{font-size:13px;color:var(--ca-ink-2)}
.inv-preview-no-photo{margin:2px 0 6px;color:var(--ca-ink-2);font-size:12px}
.inv-menu-heading{display:flex;align-items:center;justify-content:space-between;min-height:30px;padding:4px 12px;font-size:13px;font-weight:400;color:var(--ca-ink-2);border-bottom:1px solid var(--ca-line)}
.inv-menu-heading button{padding:0;border:0;background:transparent;color:var(--ca-ink-2);cursor:pointer;font:inherit}
.inv-menu-heading button:hover,.inv-menu-heading button:focus-visible{color:var(--ca-primary-ink);text-decoration:underline}
.inv-history-menu .arco-select-checkbox{display:none}
.inv-history-menu .arco-select-popup-inner{max-height:248px;padding:2px 4px!important}
.inv-history-menu .arco-select-option-wrapper{padding:0}
.inv-history-menu .arco-select-option{min-height:30px;padding:4px 8px!important;font-size:13px;font-weight:400}
.inv-recent{display:flex;align-items:center;gap:8px;width:100%;min-width:0;color:var(--ca-ink)}
.inv-recent span{flex:1;min-width:0;overflow-wrap:anywhere;line-height:18px}
.inv-recent button{border:0;background:transparent;color:var(--ca-ink-2);cursor:pointer;font:inherit}
.inv-recent button{width:18px;height:22px;padding:0;font-size:17px;line-height:22px;opacity:0}
.arco-select-option-wrapper:hover .inv-recent button,.arco-select-option-hover .inv-recent button,.inv-recent button:focus-visible{opacity:1}
.inv-recent button:hover{color:var(--ca-primary-ink)}
.inv-no-result{padding:12px;color:var(--ca-ink-2);font-size:13px}
@media(max-width:740px){.inv-menu-grid{grid-template-columns:1fr;gap:4px}}
`;
const filterMultiSelectCss = `:host{display:block;width:100%;min-width:0;font:13px var(--ca-font-sans,Arial,"PingFang SC","Microsoft YaHei",sans-serif);color:var(--ca-ink,#232A36)}#root{width:100%;min-width:0}#portal{position:fixed;inset:0;z-index:2000;pointer-events:none}#portal>*{pointer-events:auto}.fms-trigger{box-sizing:border-box;display:flex;align-items:center;width:100%;height:32px;border:1px solid transparent;border-radius:var(--ca-radius-control,4px);background:var(--ca-surface-muted,#F0F1F3);transition:border-color .15s,background-color .15s}.fms-trigger:hover:not(.fms-trigger-disabled){border-color:var(--ca-control-hover-border,#C9CED6)}.fms-trigger-open{background:var(--ca-surface,#FFFFFF);border-color:var(--ca-control-focus-border,#1978FF)}.fms-trigger-has-tags.fms-trigger-open{background:var(--ca-surface-muted,#F0F1F3);border-color:var(--ca-control-focus-border,#1978FF)}.fms-trigger-disabled{opacity:.65;cursor:not-allowed}.fms-trigger-field{flex:1;min-width:0;height:100%;display:flex;align-items:center;gap:4px;padding:0 4px 0 6px;overflow:hidden;cursor:text}.fms-trigger:not(.fms-trigger-has-tags) .fms-trigger-field{padding-left:10px}.fms-trigger-disabled .fms-trigger-field{cursor:not-allowed}.fms-tag{box-sizing:border-box;display:inline-flex;align-items:center;gap:3px;height:23px;max-width:calc(100% - 46px);min-width:0;flex:0 1 auto;padding:0 4px 0 7px;border-radius:3px;background:var(--ca-surface,#FFFFFF);color:var(--ca-ink,#232A36);font-size:12.5px;line-height:23px;white-space:nowrap}.fms-tag-label{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fms-tag-close{flex:none;display:inline-flex;align-items:center;justify-content:center;width:14px;height:14px;padding:0;border:0;border-radius:2px;background:transparent;color:var(--ca-ink-3,#626D7D);font-size:14px;line-height:1;cursor:pointer}.fms-tag-close:hover{color:var(--ca-ink,#232A36);background:var(--ca-surface-muted,#F0F1F3)}.fms-tag-more{flex:none;font-size:12px;color:var(--ca-ink-2,#4F596B);white-space:nowrap}.fms-trigger-input{box-sizing:border-box;flex:1 1 36px;min-width:32px;height:100%;padding:0 2px;border:0;background:transparent;color:var(--ca-ink,#232A36);font:inherit;outline:none}.fms-trigger-input::placeholder{color:var(--ca-ink-3,#626D7D);font-weight:400}.fms-trigger-input:disabled{cursor:not-allowed}.fms-trigger-toggle{flex:none;display:inline-flex;align-items:center;justify-content:center;width:26px;height:100%;padding:0;border:0;background:transparent;color:var(--ca-ink-3,#626D7D);cursor:pointer;outline:none}.fms-trigger-toggle:disabled{cursor:not-allowed}.fms-caret{display:inline-flex;align-items:center}.fms-trigger-open .fms-caret{color:var(--ca-primary,#1978FF)}.fms-trigger-clear{flex:none;display:inline-flex;align-items:center;justify-content:center;width:24px;height:24px;margin-right:3px;padding:0;border:0;border-radius:50%;background:transparent;color:var(--ca-line-strong,#C9CED6);cursor:pointer}.fms-trigger-clear:hover{color:var(--ca-ink-2,#4F596B)}.fms-popup{position:fixed;box-sizing:border-box;padding:6px 6px 0;border:1px solid var(--ca-popover-border,#E1E4E8);border-radius:var(--ca-radius-card,6px);background:var(--ca-popover-bg,#FFFFFF);box-shadow:var(--ca-shadow-float);color:var(--ca-ink,#232A36);z-index:2000;overflow:hidden}.fms-link-btn{border:0;padding:0;background:transparent;color:var(--ca-primary-ink,#0D5DCE);font:500 12px var(--ca-font-sans,Arial,"PingFang SC","Microsoft YaHei",sans-serif);white-space:nowrap;cursor:pointer}.fms-link-btn:hover:not(:disabled){text-decoration:underline}.fms-link-btn:disabled{opacity:.5;cursor:default}.fms-list{max-height:248px;overflow-y:auto;padding:2px 0 4px;scrollbar-gutter:stable}.fms-row{box-sizing:border-box;width:100%;display:flex;align-items:center;gap:8px;min-height:30px;padding:4px 8px;border:0;border-radius:4px;background:transparent;color:var(--ca-ink,#232A36);font:13px var(--ca-font-sans,Arial,"PingFang SC","Microsoft YaHei",sans-serif);text-align:left;cursor:pointer}.fms-row:hover:not(:disabled),.fms-row-active:not(:disabled){background:var(--ca-surface-muted,#F0F1F3)}.fms-row:disabled{color:var(--ca-disabled-ink,#8A93A0);cursor:not-allowed}.fms-row-selected{font-weight:500}.fms-row-label{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.fms-box{box-sizing:border-box;flex:none;width:14px;height:14px;display:inline-flex;align-items:center;justify-content:center;border:1px solid var(--ca-line-strong,#C9CED6);border-radius:3px;background:var(--ca-surface,#FFFFFF);color:var(--ca-on-primary,#FFFFFF)}.fms-box-checked{border-color:var(--ca-primary,#1978FF);background:var(--ca-primary,#1978FF)}.fms-hit{padding:0;background:transparent;color:var(--ca-primary,#1978FF);font-weight:600}.fms-tree-row{padding:0 4px;gap:2px;cursor:default}.fms-tree-toggle{flex:none;width:20px;height:24px;display:inline-flex;align-items:center;justify-content:center;padding:0;border:0;border-radius:3px;background:transparent;color:var(--ca-ink-3,#626D7D);cursor:pointer}.fms-tree-toggle:hover{background:var(--ca-surface-muted,#F0F1F3);color:var(--ca-ink,#232A36)}.fms-tree-spacer{flex:none;width:20px}.fms-tree-pick{flex:1;min-width:0;display:flex;align-items:center;gap:8px;min-height:30px;padding:4px 4px;border:0;background:transparent;color:inherit;font:inherit;text-align:left;cursor:pointer}.fms-tree-pick:disabled{color:var(--ca-disabled-ink,#8A93A0);cursor:not-allowed}.fms-tree-child{padding-left:28px}.fms-footer{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:0 -6px;padding:6px 10px;border-top:1px solid var(--ca-line-subtle,#ECEEF1);background:var(--ca-surface-subtle,#F6F7F8)}.fms-footer-meta{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;color:var(--ca-ink-3,#626D7D);font-size:12px}.fms-footer-actions{display:inline-flex;align-items:center;gap:8px;flex:none}.fms-all-btn{flex:none;height:24px;padding:0 10px;border:1px solid var(--ca-line-strong,#C9CED6);border-radius:4px;background:var(--ca-surface,#FFFFFF);color:var(--ca-ink,#232A36);font:500 12px var(--ca-font-sans,Arial,"PingFang SC","Microsoft YaHei",sans-serif);white-space:nowrap;cursor:pointer;transition:border-color .15s,background-color .15s,color .15s}.fms-all-btn:hover:not(:disabled){border-color:var(--ca-primary,#1978FF);color:var(--ca-primary-ink,#0D5DCE)}.fms-all-btn:disabled{opacity:.5;cursor:default}.fms-all-btn-active{border-color:rgb(25 120 255 / 40%);background:var(--ca-primary-soft,#ECF4FF);color:var(--ca-primary-ink,#0D5DCE)}.inv-filter-tools{display:flex;align-items:center;gap:8px;padding:5px 8px;color:var(--ca-ink-2,#4F596B);font-size:12px}.inv-filter-tools .btn,.inv-filter-empty .btn{margin-left:6px;padding:2px 8px;border:1px solid var(--ca-line-strong,#C9CED6);border-radius:4px;background:var(--ca-surface,#FFFFFF);color:var(--ca-ink,#232A36);font:12px inherit;cursor:pointer}.inv-filter-empty{padding:10px 8px;color:var(--ca-ink-2,#4F596B);font-size:12.5px}.fms-error{margin:4px 6px;color:var(--ca-critical,#B23D42);font-size:12px}`;
export const categoryCss = filterMultiSelectCss;
export const filterCss = filterMultiSelectCss;

export const dateCss = `
:host{display:block;width:100%;font:13px Arial,"PingFang SC",sans-serif;color:var(--ca-ink);--primary-6:var(--ca-primary-rgb);--arcoblue-6:var(--ca-primary-rgb)}
#root,.arco-picker{width:100%}
.arco-picker{box-sizing:border-box;height:32px;min-height:32px;border:1px solid transparent;border-radius:4px;background:var(--ca-surface-muted);box-shadow:none}
.arco-picker:hover{border-color:var(--ca-control-hover-border);background:var(--ca-surface-muted)}
.arco-picker-focused,.arco-picker-focused:hover{border-color:var(--ca-primary);background:var(--ca-surface-muted);box-shadow:none}
.arco-picker input{font:13px Arial,"PingFang SC",sans-serif;color:var(--ca-ink)}
.arco-picker input::placeholder{color:var(--ca-ink-3)}
#portal .arco-trigger{z-index:2000!important}.arco-picker-container{border-radius:5px;background:#fff;box-shadow:var(--ca-shadow-float)}
:host([data-ledger-source]) .arco-input-wrapper{box-sizing:border-box;width:100%;height:32px;min-height:32px;border:1px solid transparent;border-radius:var(--ca-radius-control);background:var(--ca-surface-muted);box-shadow:none}
:host([data-ledger-source]) .arco-input-wrapper:hover{border-color:var(--ca-control-hover-border)}
:host([data-ledger-source]) .arco-input-wrapper:focus-within{border-color:var(--ca-control-focus-border)}
:host([data-ledger-source]) input{font:13px Arial,"PingFang SC",sans-serif;color:var(--ca-ink)}
`;
