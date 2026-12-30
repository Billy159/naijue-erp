import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdir, writeFile, mkdtemp, readFile, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import Fastify from "fastify";
import pg from "pg";
import sharp from "sharp";
import { SharpProductImageCodec } from "../../../adapters/media/src/sharp-product-image-codec.ts";
import { PostgresBuyingScoutStore } from "../../../adapters/postgres/src/buying-scout-store.ts";
import { entityId } from "../../../packages/domain/src/values.ts";
import { createBuyingScoutHttpPlugin } from "./buying-scout-http.ts";

const accountId = entityId("account", randomUUID());
const base = "/buying-scout";
test("scout protects both business data and private images without a media configuration", async t => {
  const app = Fastify();
  t.after(() => app.close());
  app.register(createBuyingScoutHttpPlugin({
    authenticate: async ({ headers }) => headers.role ? { accountId, hallId: null, role: "FINANCE",
      roles: headers.role === "multi" ? ["FINANCE","WAREHOUSE"] : ["FINANCE"] } : null,
    store: new PostgresBuyingScoutStore({ async connect() { throw Error("unexpected access"); } }),
  }));
  for (const url of [base + "/public-link", base + "/board", base + "/catalog", base + "/files/" + randomUUID() + "/original"]) {
    assert.equal((await app.inject(url)).statusCode,401);
    assert.equal((await app.inject({ url, headers: { role: "finance" } })).statusCode,403);
  }
  assert.equal((await app.inject({ url: base + "/catalog?scope=bad", headers: { role: "multi" } })).statusCode,400);
});
test("scout searches both categories before resolving photos and keeps normal filters intact", async t => {
  const app = Fastify();
  t.after(() => app.close());
  const store = new PostgresBuyingScoutStore({ async connect() { throw Error("unexpected access"); } });
  store.getPublicToken = async () => "fixture";
  const product = (productCode: string, score = 0, sold = 0, year: number | null = 2024) => ({
    productId: randomUUID(), productCode, score, sold, year, name: "T", categoryName: "长袖T恤",
    stock: 1, collar: "圆领", purchasePrice: 30, avgDealPrice: null, sellThroughPct: 0, images: [], colorIds: [],
  });
  const short = { ...product("002Ab2012", 1, 2, 2026), categoryName: "短袖T恤", colorIds: [randomUUID()] };
  const rows = [product("X2012X", 99), product("2012A", 98), product("D2012", 1, 2, null),
    product("C2012", 1, 2), product("B2012", 1, 2), product("Z2012", 1, 3), product("Y2012", 2),
    short, product("2012"), { ...product("OTHER"), get images(): never { throw Error("unmatched photo"); } }];
  store.catalog = async category => category === "all" ? rows : category === "short" ? [short] : [];
  app.register(createBuyingScoutHttpPlugin({ store, authenticate: async () => ({ accountId, hallId: null, role: "ADMIN" }) }));
  for (const prefix of [base, base + "/public/fixture"]) {
    const get = (params: string) => app.inject(prefix + "/catalog?" + params);
    const result = (await get("search=%202012%20&scope=y26&costBand=ge80&collar=other&onlyWithImage=1&sort=sold")).json();
    assert.equal(result.search, "2012");
    assert.equal(result.category, "short");
    assert.deepEqual(result.items.map((r: typeof short) => r.productCode),
      ["2012", "Y2012", "Z2012", "002Ab2012", "B2012", "C2012", "D2012", "2012A", "X2012X"]);
    assert.equal(result.items[0].sold, 0);
    assert.equal(result.items[0].categoryName, "长袖T恤");
    assert.deepEqual(result.summary, { totalCount: 9, y26Count: 1, withImageCount: 1, collars: [] });
    for (const search of ["002", "aB"]) {
      const hit = (await get("category=long&scope=all&search=" + search)).json();
      assert.deepEqual(hit.items.map((r: typeof short) => r.productCode), [short.productCode]);
    }
    assert.equal((await get("search=" + "a".repeat(81))).statusCode, 400);
    assert.equal((await get("search=a&search=b")).statusCode, 400);
    const normal = (await get("")).json();
    assert.equal(normal.search, undefined);
    assert.equal(normal.items.length, 1);
    assert.deepEqual(normal.summary.collars, ["圆领"]);
    assert.deepEqual((await get("search=%20")).json(), normal);
    assert.deepEqual((await get("costBand=ge80")).json().items, []);
  }
});
test("scout HTTP, PostgreSQL, real image codec and disk", { skip: !process.env.NAIJUE_TEST_PG_URL }, async t => {
  const url = new URL(process.env.NAIJUE_TEST_PG_URL!);
  const admin = new pg.Pool({ connectionString: url.href });
  for (const [role, opts] of [
    ["erp35_owner_20261110_r3", "LOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
    ["erp_unified27_runtime_2393dbc6db9581c2", "NOLOGIN NOSUPERUSER NOINHERIT NOCREATEROLE NOCREATEDB NOBYPASSRLS"],
  ] as const) {
    const ex = await admin.query("SELECT 1 FROM pg_catalog.pg_roles WHERE rolname = $1", [role]);
    if (ex.rowCount === 0) await admin.query(`CREATE ROLE ${role} ${opts}`);
  }
  const db = "scout_test_" + randomUUID().replaceAll("-","");
  await admin.query("CREATE DATABASE " + db);
  url.pathname = "/" + db;
  const pool = new pg.Pool({ connectionString: url.href });
  const mediaRoot = await mkdtemp(path.join(tmpdir(),"scout-test-"));
  const app = Fastify();
  t.after(async () => {
    await app.close();
    await pool.end();
    await admin.query("DROP DATABASE " + db);
    await admin.end();
    await rm(mediaRoot,{ recursive: true, force: true });
  });
  await pool.query(`CREATE SCHEMA naijue_erp AUTHORIZATION erp35_owner_20261110_r3;
    CREATE FUNCTION naijue_erp.standard_business_ready() RETURNS boolean LANGUAGE SQL AS 'SELECT true';
    SET search_path=naijue_erp;
    CREATE TABLE user_account(id uuid PRIMARY KEY);
    CREATE TABLE product_category(id int,name text);
    CREATE TABLE product(id uuid,product_code text,name text,year int,collar_pants_type text,purchase_price numeric,category_id int,deleted_at timestamp);
    CREATE TABLE sku(id int,product_id uuid,color_id int,size_id int);
    CREATE TABLE color(id int,name text);
    CREATE TABLE size(id int,name text);
    CREATE TABLE hall(id int,name text);
    CREATE TABLE inventory_balance(sku_id int,quantity numeric);
    CREATE TABLE hall_sku_daily_sales_summary(product_id uuid,sku_id int,hall_id int,business_date date,sold numeric,revenue_cents numeric);
    CREATE TABLE product_image(id uuid,product_id uuid,file_ref text,mime text,byte_size int,image_role text,display_order int);
    CREATE TABLE product_color_photo(id uuid,product_id uuid,display_order int,created_at timestamp,file_path text,thumb_path text,mime text);
    INSERT INTO user_account VALUES ('${accountId}');
    RESET search_path;`);
  const sql = await readFile(new URL("../../../adapters/postgres/migrations/0048_buying_scout.sql",import.meta.url),"utf8");
  await pool.query(sql);
  const store = new PostgresBuyingScoutStore(pool);
  const token = await store.getPublicToken();
  assert.equal(token.length,24);
  await pool.query(sql);
  assert.equal(await store.getPublicToken(),token);
  const pub = base + "/public/" + token;
  const origin = "https://example.invalid";
  const mediaPath = (pid: string, id: string) => "/api/products/media/" + pid + "/" + id + "/" + "a".repeat(64);
  app.register(createBuyingScoutHttpPlugin({ store, mediaRoot, codec: new SharpProductImageCodec(),
    authorization: { async authorize(_, intent) { return { productId: intent.parameters.productId }; } },
    productMedia: {
      deliveryOrigin: origin,
      async resolveThumbnails({ productId, images }) {
        return images.map(i => ({ imageId:i.id, variant:"thumbnail" as const, url:origin+mediaPath(productId,i.id)+"/thumbnail" }));
      },
      async resolveOriginal({ productId, images }) {
        const imageId = images[0]!.id;
        return { imageId, variant:"original", url:origin+mediaPath(productId,imageId)+"/original" };
      },
    },
    authenticate: async ({ url }) => url.startsWith(base+"/public/") ? null : ({ accountId,role: "ADMIN",hallId: null }) }));
  const post = async (route: string, payload: Record<string, unknown>, method: "POST" | "PATCH" = "POST") => {
    const res = await app.inject({ method,url: base + route,payload });
    assert.equal(res.statusCode,200,res.body);
    return res.json();
  };
  await t.test("reuse trimmed supplier, create WAIT, change supplier and clear price", async () => {
    const a = await post("/suppliers",{ name: " A档 " });
    assert.equal(a.name,"A档");
    assert.equal((await post("/suppliers",{ name: "a档" })).id,a.id);
    const item = await post("/items",{ supplierName: "a档", purchasePrice: 30 });
    assert.equal(item.status,"WAIT");
    assert.equal(item.supplierId,a.id);
    const updated = await post("/items/"+item.id,{ supplierName: "B", purchasePrice: null,tags:["翻领"],status:"MUST" },"PATCH");
    assert.notEqual(updated.supplierId,a.id);
    assert.equal(updated.purchasePrice,null);
    assert.deepEqual(updated.tags,["翻领"]);
    assert.equal((await app.inject(base+"/board")).json().suppliers.length,2);
    assert.equal((await app.inject({ method:"POST",url:base+"/items",payload:{ supplierId:a.id,purchasePrice:-1 } })).statusCode,400);
  });
  await t.test("eight uploads then two racing for the last slot, refill slot 4, authenticated read and cleanup", async () => {
    const item = await post("/items",{ supplierName:"A档" });
    const target = base+"/items/"+item.id;
    const payload = await sharp({ create:{ width:12,height:8,channels:3,background:"red" } }).png().toBuffer();
    const upload = () => app.inject({ method:"POST",url:target+"/photos",headers:{ "content-type":"image/png" },payload });
    const results = [];
    for (let i=0;i<8;i++) results.push(await upload());
    results.push(...await Promise.all([upload(),upload()]));
    assert.equal(results.filter(r => r.statusCode === 200).length,9);
    assert.equal(results.find(r => r.statusCode === 400)?.json().error.code,"PHOTO_LIMIT_EXCEEDED");
    const dir = path.join(mediaRoot,"buying-scout",item.id);
    assert.equal((await upload()).json().error.code,"PHOTO_LIMIT_EXCEEDED");
    assert.equal((await readdir(dir)).length,18);
    const photos = (await app.inject(base+"/board")).json().items[0].photos;
    assert.equal(photos.length,9);
    const p = photos[4];
    assert.deepEqual((await app.inject(p.originalUrl.slice(4))).rawPayload,payload);
    assert.equal((await app.inject(p.thumbnailUrl.slice(4))).headers["content-type"],"image/webp");
    const original = (await pool.query("UPDATE naijue_erp.buying_scout_photo SET file_path='../outside' WHERE id=$1 RETURNING mime",[p.id])).rows[0];
    assert.equal(original.mime,"image/png");
    assert.equal((await app.inject(p.originalUrl.slice(4))).statusCode,404);
    await pool.query("UPDATE naijue_erp.buying_scout_photo SET file_path=$2 WHERE id=$1",[p.id,"buying-scout/"+item.id+"/"+p.id+".png"]);
    assert.equal((await app.inject({ method:"DELETE",url:base+"/photos/"+p.id })).statusCode,200);
    assert.equal((await readdir(dir)).length,16);
    assert.equal((await upload()).json().displayOrder,4);
    assert.equal((await app.inject({ method:"DELETE",url:target })).statusCode,200);
    assert.deepEqual(await readdir(dir),[]);
    assert.equal((await app.inject(photos[0].originalUrl.slice(4))).statusCode,404);
  });
  await t.test("public link mirrors card operations without a session and rejects invalid tokens", async () => {
    const link = (await app.inject(base+"/public-link")).json();
    assert.deepEqual(link,{ token,path:"/m/buying/"+token });
    for (const route of ["/catalog","/board","/files/"+randomUUID()+"/thumbnail","/product-images/main/"+randomUUID()+"/original"]) {
      assert.equal((await app.inject(base+"/public/invalid"+route)).statusCode,404);
    }
    assert.equal((await app.inject({ method:"POST",url:base+"/public/invalid/items",payload:{} })).statusCode,404);
    const supplier = (await app.inject({ method:"POST",url:pub+"/suppliers",payload:{ name:"手机档口" } })).json();
    assert.ok(supplier.id);
    const card = (await app.inject({ method:"POST",url:pub+"/items",payload:{ supplierId:supplier.id } })).json();
    assert.equal(card.status,"WAIT");
    const target = pub+"/items/"+card.id;
    assert.equal((await app.inject({ method:"PATCH",url:target,payload:{ status:"MUST" } })).json().status,"MUST");
    const payload = await sharp({ create:{ width:12,height:8,channels:3,background:"blue" } }).png().toBuffer();
    const photo = (await app.inject({ method:"POST",url:target+"/photos",headers:{ "content-type":"image/png" },payload })).json();
    assert.equal(photo.originalUrl,"/api"+pub+"/files/"+photo.id+"/original");
    const board = (await app.inject(pub+"/board")).json();
    assert.deepEqual(board.items[0].photos,[photo]);
    assert.deepEqual((await app.inject(photo.originalUrl.slice(4))).rawPayload,payload);
    assert.equal((await app.inject(photo.thumbnailUrl.slice(4))).statusCode,200);
    assert.equal((await app.inject({ method:"DELETE",url:pub+"/photos/"+photo.id })).statusCode,200);
    assert.equal((await app.inject({ method:"DELETE",url:target })).statusCode,200);
  });
  await t.test("category, year, image and cost filters, score versus sales, detail breakdown", async () => {
    const a=randomUUID(),b=randomUUID(),c=randomUUID(),pic=randomUUID();
    await pool.query(`SET search_path=naijue_erp;
      INSERT INTO product_category VALUES (1,'短袖T恤'),(2,'长袖T恤');
      INSERT INTO product VALUES ('${a}','A','A',2026,'翻领',49,1,null),('${b}','B','B',2026,'圆领',79.5,1,null),('${c}','C','C',2024,'立领',80,2,null);
      INSERT INTO product_color_photo VALUES ('${pic}','${a}',0,now());
      INSERT INTO color VALUES (1,'红'); INSERT INTO size VALUES (1,'L'),(2,'空尺码');
      INSERT INTO hall VALUES (1,'甲'),(2,'乙');
      INSERT INTO sku VALUES (1,'${a}',1,1),(2,'${b}',1,1),(4,'${a}',1,2);
      INSERT INTO inventory_balance VALUES (1,1),(1,1),(2,80);
      INSERT INTO hall_sku_daily_sales_summary VALUES
        ('${a}',1,1,'2026-01-01',4,44000),('${a}',1,2,'2026-12-31',4,40000),
        ('${a}',1,1,'2027-01-01',50,50000),('${b}',2,1,'2026-05-01',20,20000),('${c}',3,1,'2026-04-03',1,100);
      RESET search_path`);
    const get = async (suffix="") => {
      const res = await app.inject(base+"/catalog"+suffix);
      assert.equal(res.statusCode,200,res.body);
      return res.json();
    };
    const top=(await get()).items[0];
    assert.equal(top.productCode,"A");
    assert.equal(top.score,640);
    assert.equal(top.avgDealPrice,105);
    assert.equal(top.thumbnailUrl,"/api/product-color-photos/files/"+pic+"/thumbnail");
    assert.equal((await get("?sort=sold")).items[0].productCode,"B");
    assert.equal((await get("?onlyWithImage=1&costBand=lt50&collar=翻领")).items.length,1);
    assert.equal((await get("?category=long&costBand=ge80")).items[0].productCode,"C");
    assert.equal((await get("?category=long&scope=y2526")).items.length,0);
    const main = randomUUID();
    await pool.query(`INSERT INTO naijue_erp.product_image VALUES
      (gen_random_uuid(),$1,'other','image/jpeg',42,'DETAIL',0),($2,$1,'main','image/jpeg',42,'MAIN',3)`,[a,main]);
    assert.equal((await get()).items[0].thumbnailUrl,mediaPath(a,main)+"/thumbnail");
    const detail=await get("/"+a);
    assert.equal(detail.photos.length,3);
    assert.equal(detail.photos[0].originalUrl,mediaPath(a,main)+"/original");
    assert.equal(detail.photos[2].id,pic);
    assert.deepEqual(detail.colors,[{ name:"红",sold:8,stock:2 }]);
    assert.deepEqual(detail.sizes,[{ name:"L",sold:8,stock:2 }]);
    assert.equal(detail.halls.length,2);
    const stage = randomUUID();
    const folder = "color-photos/"+a+"/"+randomUUID();
    await pool.query("UPDATE naijue_erp.product_image SET file_ref=$1 WHERE id=$2",["staged-product-media:"+stage,main]);
    await pool.query("UPDATE naijue_erp.product_color_photo SET file_path=$1,thumb_path=$2,mime='image/png' WHERE id=$3",
      [folder+"/"+pic+".png",folder+"/"+pic+".thumb.webp",pic]);
    const png = await sharp({ create:{ width:12,height:8,channels:3,background:"blue" } }).png().toBuffer();
    const webp = await sharp(png).webp().toBuffer();
    for (const [dir,file,thumb] of [["stages/"+stage,"original.bin","thumbnail.webp"],[folder,pic+".png",pic+".thumb.webp"]] as const) {
      await mkdir(path.join(mediaRoot,dir),{recursive:true});
      await writeFile(path.join(mediaRoot,dir,file),png);
      await writeFile(path.join(mediaRoot,dir,thumb),webp);
    }
    const list = (await app.inject(pub+"/catalog")).json();
    assert.equal(list.items[0].thumbnailUrl,"/api"+pub+"/product-images/main/"+main+"/thumbnail");
    const publicDetail = (await app.inject(pub+"/catalog/"+a)).json();
    assert.equal(publicDetail.photos.length,2);
    for (const photo of publicDetail.photos) {
      assert.deepEqual((await app.inject(photo.thumbnailUrl.slice(4))).rawPayload,webp);
      assert.deepEqual((await app.inject(photo.originalUrl.slice(4))).rawPayload,png);
    }
    const white=randomUUID(), color=randomUUID(), front=randomUUID();
    await pool.query(`INSERT INTO naijue_erp.product_image VALUES
      (gen_random_uuid(),$1,$2,'image/jpeg',42,'DETAIL',0),
      ($3,$1,'white','image/jpeg',42,'WHITE_BACKGROUND',9),
      ($4,$1,'color','image/jpeg',42,'COLOR',5),
      ($5,$1,'front','image/jpeg',42,'FRONT',0)`,[a,"staged-product-media:"+stage,white,color,front]);
    await pool.query(`INSERT INTO naijue_erp.product_color_photo
      SELECT gen_random_uuid(),product_id,1,now(),file_path,thumb_path,mime
      FROM naijue_erp.product_color_photo WHERE id=$1`,[pic]);
    const ranked = await get("/"+a);
    assert.equal(ranked.photos.length,6);
    assert.deepEqual(ranked.photos.slice(0,4).map((p: { id:string }) => p.id),[main,white,color,front]);
    assert.equal(ranked.photos[5].id,pic);
    assert.equal((await app.inject(pub+"/catalog/"+a)).json().photos.length,2);
    await pool.query("UPDATE naijue_erp.product SET category_id=3 WHERE id=$1",[a]);
    assert.equal((await app.inject(list.items[0].thumbnailUrl.slice(4))).statusCode,404);
  });
});
