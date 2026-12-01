import ts from 'typescript';
/** Driver-free review helpers for the inventory membership rewrite. These do not execute SQL. */
const projection = "SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id, p.size_group_id FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id";
const previousProjection = "SELECT s.id, s.product_id, s.color_id, s.fit_id, s.size_id FROM naijue_erp.sku s JOIN matched_products p ON p.id = s.product_id";
const membership = `EXISTS (SELECT 1 FROM filtered_skus s WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = s.size_group_id AND m.size_id = s.size_id)) AS invalid_sku_size`;
const previousMembership = `EXISTS (SELECT 1 FROM filtered_skus s JOIN matched_products p ON p.id = s.product_id WHERE NOT EXISTS (
      SELECT 1 FROM naijue_erp.size_group_member m WHERE m.size_group_id = p.size_group_id AND m.size_id = s.size_id)) AS invalid_sku_size`;

/** Reconstruct exactly the reviewed preceding expression, not a second implementation or production fallback. */
export function previousInventoryMembershipSource(source: string): string {
  if (source.split(projection).length !== 2 || source.split(membership).length !== 2)
    throw new Error("Expected one reviewed projected group and one catalog-status membership expression");
  return source.replace(projection, previousProjection).replace(membership, previousMembership);
}

/** Extract only the actual finite catalogue/status SQL. No JavaScript evaluation or query execution. */
export function inventoryCatalogStatusSql(source: string, seasonArray = false, runtime27 = false, excludePage = false, sealedOnly = false): string {
  if(typeof seasonArray!=='boolean')throw new Error('Explicit finite season selector required');
  const sf=ts.createSourceFile('inventory-query-reader.ts',source,ts.ScriptTarget.Latest,true);
  let catalogue:ts.Expression|undefined,status:ts.Expression|undefined,cutoff:ts.Expression|undefined,catalogues=0,statuses=0,cutoffs=0;
  const visit=(node:ts.Node):void=>{
    if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='catalog'){
      catalogues++;
      const fn=node.initializer;
      if(!fn||!ts.isArrowFunction(fn)||fn.parameters.length!==1||fn.parameters[0]!.name.getText(sf)!=='seasonArray'||ts.isBlock(fn.body))throw new Error('Unreviewed catalogue function');
      catalogue=fn.body;
    }
    if(ts.isVariableDeclaration(node)&&ts.isIdentifier(node.name)&&node.name.text==='cutoffProofSets'){
      cutoffs++;
      const fn=node.initializer;
      if(!fn||!ts.isArrowFunction(fn)||fn.parameters.map(p=>p.name.getText(sf)).join(',')!=='warehouses,skus,batch'||ts.isBlock(fn.body))throw new Error('Unreviewed cutoff proof function');
      cutoff=fn.body;
    }
    if(ts.isFunctionDeclaration(node)&&node.name?.text==='catalogStatusGroup'){
      const queries:ts.Expression[]=[];
      const query=(child:ts.Node):void=>{if(ts.isCallExpression(child)&&ts.isIdentifier(child.expression)&&child.expression.text==='query'){
        if(child.arguments.length!==2||child.arguments[1]!.getText(sf)!=='excludePage ? [...values, pageSkuIds] : values')throw new Error('Unreviewed catalog-status query');queries.push(child.arguments[0]!);
      }ts.forEachChild(child,query);};query(node);
      statuses++;if(queries.length!==1)throw new Error('Expected one bounded catalog-status query');status=queries[0];
    }
    ts.forEachChild(node,visit);
  };visit(sf);
  if(catalogues!==1||statuses!==1||cutoffs!==1||!catalogue||!status||!cutoff||!ts.isTemplateExpression(cutoff)||!ts.isTemplateExpression(catalogue)||catalogue.templateSpans.length!==1||!ts.isTemplateExpression(status)||status.templateSpans.length!==9)throw new Error('Expected the reviewed finite inventory catalogue and status query');
  const span=catalogue.templateSpans[0]!,condition=span.expression;
  if(!ts.isConditionalExpression(condition)||!ts.isIdentifier(condition.condition)||condition.condition.text!=='seasonArray'
    ||!ts.isStringLiteral(condition.whenTrue)||condition.whenTrue.text!=='p.season_ids && $7::uuid[]'
    ||!ts.isStringLiteral(condition.whenFalse)||condition.whenFalse.text!=='p.season_id = ANY($7::uuid[])')throw new Error('Unreviewed catalogue interpolation');
  const catalogSql=catalogue.head.text+(seasonArray?condition.whenTrue.text:condition.whenFalse.text)+span.literal.text;
  if (typeof runtime27 !== 'boolean' || typeof excludePage !== 'boolean' || (excludePage && !runtime27))
    throw new Error('Explicit finite status selectors required');
  const [tagSpan, statusSpan, stockSpan, sealedSpan, treeSpan, uncoveredSpan, invalidSpan, unknownSpan, quantitySpan] = status.templateSpans as unknown as readonly [ts.TemplateSpan, ts.TemplateSpan, ts.TemplateSpan, ts.TemplateSpan, ts.TemplateSpan, ts.TemplateSpan, ts.TemplateSpan, ts.TemplateSpan, ts.TemplateSpan];
  if (statusSpan.expression.getText(sf) !== 'catalog(seasonArray)' || status.head.text !== '/* inventory:')
    throw new Error('Unreviewed catalog-status interpolation');
  const branch = (expr: ts.Expression, selector: string): ts.ConditionalExpression => {
    if (!ts.isConditionalExpression(expr) || !ts.isIdentifier(expr.condition) || expr.condition.text !== selector)
      throw new Error('Unreviewed catalog-status selector');
    return expr;
  };
  const literal = (expr: ts.Expression, expected?: string): string => {
    if ((!ts.isStringLiteral(expr) && !ts.isNoSubstitutionTemplateLiteral(expr)) || (expected !== undefined && expr.text !== expected))
      throw new Error('Unreviewed catalog-status literal');
    return expr.text;
  };
  const stock = branch(stockSpan.expression, 'runtime27');
  if (!ts.isTemplateExpression(stock.whenTrue) || stock.whenTrue.templateSpans.length !== 3)
    throw new Error('Unreviewed stock SQL shape');
  const [pageSpan, proofSpan, maintainedSpan] = stock.whenTrue.templateSpans;
  const maintainedBranch = branch(maintainedSpan!.expression, 'maintained');
  literal(maintainedBranch.whenTrue);
  const fallback = maintainedBranch.whenFalse;
  if (!ts.isTemplateExpression(fallback) || fallback.templateSpans.length !== 4)
    throw new Error('Unreviewed native stock fallback SQL shape');
  const [coverageSpan, missingSpan, stateSpan, countSpan] = fallback.templateSpans;
  const page = branch(pageSpan!.expression, 'excludePage');
  const pageSql = literal(page.whenTrue, 'WHERE NOT (s.id = ANY($9::uuid[]))'), allSql = literal(page.whenFalse, '');
  if (proofSpan!.expression.getText(sf) !== 'cutoffProofSets("authorized_warehouses", "stock_skus", "$8")')
    throw new Error('Unreviewed cutoff proof interpolation');
  const bindings = { warehouses:'authorized_warehouses', skus:'stock_skus', batch:'$8' };
  if (cutoff.templateSpans.map(x=>x.expression.getText(sf)).join(',') !== 'batch,warehouses,skus')
    throw new Error('Unreviewed cutoff proof interpolation');
  const proof = cutoff.head.text + cutoff.templateSpans.map(x=>bindings[x.expression.getText(sf) as keyof typeof bindings]+x.literal.text).join('');
  const chooseSealed = (span: ts.TemplateSpan) => {
    const choice = branch(span.expression, 'sealedOnly');
    return literal(sealedOnly ? choice.whenTrue : choice.whenFalse) + span.literal.text;
  };
  const currentStock = stock.whenTrue.head.text + (excludePage ? pageSql : allSql) + pageSpan!.literal.text + proof + proofSpan!.literal.text
    + fallback.head.text + [coverageSpan!, missingSpan!, stateSpan!, countSpan!].map(chooseSealed).join('') + maintainedSpan!.literal.text;

  const noStock = literal(stock.whenFalse, '');
  const tree = branch(treeSpan.expression, 'retainedDelete');
  literal(tree.whenTrue);
  const legacyTree = literal(tree.whenFalse);
  const uncovered = branch(uncoveredSpan.expression, 'runtime27');
  const currentUncovered = literal(uncovered.whenTrue, 'false'), legacyUncovered = literal(uncovered.whenFalse);
  const invalid = branch(invalidSpan.expression, 'runtime27');
  const currentInvalid = literal(invalid.whenTrue, '(SELECT invalid_balance FROM stock_summary)'), legacyInvalid = literal(invalid.whenFalse);
  const unknown = branch(unknownSpan.expression, 'runtime27');
  const currentUnknown = literal(unknown.whenTrue, '(SELECT unknown_count FROM stock_summary)'), legacyUnknown = literal(unknown.whenFalse, "'0'::text");
  const quantity = branch(quantitySpan.expression, 'runtime27');
  const currentQuantity = literal(quantity.whenTrue, '(SELECT quantity FROM stock_summary)'), legacyQuantity = literal(quantity.whenFalse);
  const sql = status.head.text + chooseSealed(tagSpan) + catalogSql + statusSpan.literal.text + (runtime27 ? currentStock : noStock) + stockSpan.literal.text + chooseSealed(sealedSpan) + legacyTree + treeSpan.literal.text
    + (runtime27 ? currentUncovered : legacyUncovered) + uncoveredSpan.literal.text
    + (runtime27 ? currentInvalid : legacyInvalid) + invalidSpan.literal.text
    + (runtime27 ? currentUnknown : legacyUnknown) + unknownSpan.literal.text
    + (runtime27 ? currentQuantity : legacyQuantity) + quantitySpan.literal.text;
  if (sql.includes('${')) throw new Error('Unresolved query interpolation is not accepted');
  return sql;
}
