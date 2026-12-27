import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

const scripts = Object.fromEntries(
    ['config', 'ui', 'api', 'search', 'app'].map(name => [
        name, readFileSync(new URL(`../js/${name}.js`, import.meta.url), 'utf8')
    ])
);
const avengers = '复仇者联盟';
const video = (vod_id, vod_name, fields = {}) => ({ vod_id, vod_name, ...fields });
const unrelated = video(90, '奔跑吧·大湾区篇', { vod_content: `简介中提到${avengers}` });

function createPage(reply, custom = []) {
    const elements = new Map();
    const element = id => {
        if (!elements.has(id)) {
            const classes = new Set();
            elements.set(id, {
                innerHTML: '',
                textContent: '',
                classList: {
                    add: name => classes.add(name),
                    remove: name => classes.delete(name),
                    contains: name => classes.has(name)
                }
            });
        }
        return elements.get(id);
    };
    const queries = [];
    const context = vm.createContext({
        URL, Response, AbortController, setTimeout, clearTimeout,
        console: { warn() {} },
        localStorage: {
            getItem: key => ({
                selectedAPIs: '["mdzy","zuid"]',
                customAPIs: JSON.stringify(custom)
            })[key] ?? null
        },
        document: { body: element('body'), getElementById: element, addEventListener() {} },
        location: { origin: 'http://localhost' },
        history: { pushState() {} },
        async fetch(path) {
            assert.ok(path.startsWith('/proxy/'));
            const upstream = new URL(decodeURIComponent(path.slice('/proxy/'.length)));
            queries.push(upstream);
            return Response.json(await reply(upstream));
        },
        fail: message => assert.fail(message)
    });
    context.window = context;
    for (const name of ['config', 'ui', 'api', 'search', 'app']) {
        vm.runInContext(scripts[name], context, { filename: `js/${name}.js` });
    }
    vm.runInContext(`
        saveSearchHistory = () => {};
        showLoading = hideLoading = () => {};
        showToast = fail;
    `, context);
    return { context, element, queries };
}

test('aggregated results, counts and source filters exclude unrelated videos on every page', async () => {
    const { context, element, queries } = createPage(url => {
        const page = url.searchParams.get('pg');
        if (url.hostname.includes('mdzy')) {
            return page === '2'
                ? { list: [unrelated, video(2, `${avengers}：九头蛇反扑`)] }
                : { pagecount: '2', list: [video(1, `${avengers}：英雄聚首`), unrelated] };
        }
        return { pagecount: 2, list: page === '2' ? [unrelated] : [unrelated, video(3, `${avengers}4`)] };
    });
    element('searchInput').value = avengers;
    await context.search();

    assert.equal(queries.length, 4);
    assert.ok(queries.every(url => url.searchParams.get('wd') === avengers));
    assert.equal(element('posterWallArea').classList.contains('hidden'), true);
    assert.equal(element('resultsArea').classList.contains('hidden'), false);
    assert.equal(element('searchResultsCount').textContent, 3);
    assert.match(element('searchSourceFilters').innerHTML, /最大资源 \(1\)/);
    assert.match(element('results').innerHTML, /复仇者联盟：九头蛇反扑/);
    assert.doesNotMatch(element('results').innerHTML, /奔跑吧/);

    context.filterSearchResultsBySource('zuid');
    assert.equal(element('searchResultsCount').textContent, 1);
    assert.match(element('results').innerHTML, /复仇者联盟4/);
    assert.doesNotMatch(element('results').innerHTML, /奔跑吧|九头蛇反扑/);
});

test('an upstream catalog response produces the empty state', async () => {
    const { context, element } = createPage(() => ({ list: [unrelated, null, video(91, '名侦探柯南')] }));
    element('searchInput').value = avengers;
    await context.search();

    assert.equal(element('searchResultsCount').textContent, 0);
    assert.match(element('results').innerHTML, /未检索到匹配的影视资源/);
    assert.equal(element('searchSourceFilters').classList.contains('hidden'), true);
});

test('custom sources retain aliases and credits, and a missing match on page one does not discard page two', async () => {
    const custom = { url: 'https://catalog.example/vod', name: '测试片源' };
    const { context, queries } = createPage(url => {
        if (!url.searchParams.has('pg')) return { pagecount: 2, list: [unrelated] };
        return { list: [
            video(1, '<b>Ａｌｅｘ&nbsp;Ｇｒｅｅｎ</b>'),
            video(2, '别名示例', { vod_sub: 'Alex-Green' }),
            video(3, '原文示例', { vod_en: 'Alex Green' }),
            video(4, '导演示例', { vod_director: 'Alex Green' }),
            video(5, '主演示例', { vod_actor: 'Alex Green, Jamie Lee' }),
            video(6, '简介示例', { vod_content: 'Alex Green' })
        ] };
    }, [custom]);
    const result = await context.searchByAPIAndKeyWord('custom_0', 'alex green');
    assert.deepEqual(Array.from(result, item => item.vod_id), [1, 2, 3, 4, 5]);
    assert.ok(result.every(item => item.source_name === custom.name && item.api_url === custom.url));
    assert.equal(queries.length, 2);

    const firstPageOnly = await context.searchByAPIAndKeyWord('custom_0', 'alex green', 1);
    assert.equal(firstPageOnly.length, 0);
    assert.equal(queries.length, 3);
});

test('the single-source search endpoint uses the same relevance rule', async () => {
    const { context } = createPage(() => ({ list: [unrelated, video(1, avengers)] }));
    const response = await context.fetch(`/api/search?source=zuid&wd=${encodeURIComponent(avengers)}`);
    const data = await response.json();
    assert.equal(data.code, 200);
    assert.deepEqual(data.list.map(item => item.vod_name), [avengers]);
    assert.equal(data.list[0].source_code, 'zuid');
});

test('removed sources are unavailable and requests without a source use 如意资源', async () => {
    const { context, queries } = createPage(() => ({ list: [video(1, avengers)] }));
    const sources = vm.runInContext('Object.keys(API_SITES)', context);
    for (const removed of ['heimuer', 'dbzy', 'wolong', 'hwba', 'mozhua', 'wwzy', 'yingju']) {
        assert.ok(!sources.includes(removed));
    }
    const search = await context.fetch(`/api/search?wd=${encodeURIComponent(avengers)}`);
    assert.equal((await search.json()).list[0].source_code, 'ruyi');
    const detail = await context.fetch('/api/detail?id=1');
    assert.equal((await detail.json()).videoInfo.source_code, 'ruyi');
    assert.ok(queries.every(url => url.hostname === 'cj.rycjapi.com'));
});

test('new sources accept catalog, search and detail parameters', async () => {
    const { context, queries } = createPage(() => ({ list: [video(1, avengers)] }));
    const endpoints = {
        maotai: 'https://caiji.maotaizy.cc/api.php/provide/vod/at/json/',
        huya: 'https://www.huyaapi.com/api.php/provide/vod/at/json',
        hongniu: 'https://www.hongniuzy2.com/api.php/provide/vod',
        guangsu: 'https://api.guangsuapi.com/api.php/provide/vod',
        jinying: 'https://jyzyapi.com/provide/vod',
        xinlang: 'https://api.xinlangapi.com/xinlangapi.php/provide/vod'
    };

    for (const [source, base] of Object.entries(endpoints)) {
        const feed = await context.fetchVodFeedFromSource(source, 2);
        assert.equal(feed[0].source_code, source);
        const search = await context.searchByAPIAndKeyWord(source, avengers);
        assert.equal(search[0].source_code, source);
        const detail = await context.fetch(`/api/detail?id=1&source=${source}`);
        assert.equal((await detail.json()).videoInfo.source_code, source);
        const [feedUrl, searchUrl, detailUrl] = queries.slice(-3);
        assert.equal(feedUrl.href, `${base}?ac=videolist&pg=2`);
        assert.equal(searchUrl.href, `${base}?ac=videolist&wd=${encodeURIComponent(avengers)}`);
        assert.equal(detailUrl.href, `${base}?ac=videolist&ids=1`);
    }
});
