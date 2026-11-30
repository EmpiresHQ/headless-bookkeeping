const DESIGN_DIRECTIONS=[['quiet','04','Минимальный']];
function designSwitcher(){return '';}
function designOverview(){return quietOverview();}
function attentionRows(){return [
 {kind:'review',name:'Проверить документы',sub:'Уточнить данные перед учётом',count:purchases().filter(x=>x.status==='review').length,icon:'file'},
 {kind:'approval',name:'Согласовать покупки',sub:'Решения, которые нельзя принять автоматически',count:purchases().filter(x=>x.status==='approval').length,icon:'shield'},
 {kind:'bank',name:'Связать платежи',sub:'Предложения и частичные оплаты',count:unresolved().length,icon:'link'},
 {kind:'nodoc',name:'Добавить чеки',sub:'Подтверждения уже оплаченных покупок',count:purchases().filter(x=>!x.doc).length,icon:'upload'},
 {kind:'draft',name:'Закончить черновики',sub:'Сохранено, но пока не учтено',count:purchases().filter(x=>x.status==='draft').length,icon:'clock'}
 ].filter(x=>x.count);}
function quietOverview(){return `<div class="quiet-dashboard">${heading('Обзор','Ноябрь 2026',btn('Добавить документ','upload','primary','plus'))}<div class="quiet-numbers"><div><span>На счетах</span><strong>${money(12842.76)}</strong><small>LHV · по выписке</small></div><div><span>Продажи за месяц</span><strong>${money(total(sales()))}</strong><small>Выставленные счета</small></div><div><span>Расходы за месяц</span><strong>${money(total(purchases().filter(x=>x.status==='posted')))}</strong><small>Учтённые покупки</small></div></div><section class="quiet-tasks"><h2>Нужно разобрать</h2>${attentionRows().map(t=>`<button data-task="${t.kind}" class="quiet-task"><span>${t.name}</span><span class="quiet-task-count">${t.count}</span>${icon('chevron')}</button>`).join('')||'<p class="subtle">Всё разобрано</p>'}</section><section class="quiet-recent"><div class="section-title"><h2>Последние покупки</h2><a class="text-link" href="#/purchases">Все покупки ${icon('chevron')}</a></div>${recordTable(purchases().slice(0,3),true)}</section><a class="quiet-period" href="#/reports"><span>Ноябрь 2026 <span class="subtle">· Отчётность и закрытие месяца</span></span>${icon('chevron')}</a></div>`;}
