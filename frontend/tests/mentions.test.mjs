// @mentions in chats: spotting the name being typed and highlighting tagged names.
//
//   node --test frontend/tests/mentions.test.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { load } from './helpers/load.mjs';

const { mentionQueryAt, withMentions } = await load('views/chat/mentions.tsx');

test('finds the @query just before the caret', () => {
    assert.equal(mentionQueryAt('hi @gul', 7), 'gul');
    assert.equal(mentionQueryAt('@', 1), '');
    assert.equal(mentionQueryAt('mail a@b.com', 12), null); // an email isn't a mention
    assert.equal(mentionQueryAt('@gul done', 9), null);
});

test('highlights full names, longest first, and leaves other text alone', () => {
    const parts = withMentions('hey @Gulshan Prajapati and @Gul.', ['Gul', 'Gulshan Prajapati']);
    const marked = parts.filter(p => typeof p !== 'string').map(p => p.props.children);
    assert.deepEqual(marked, ['@Gulshan Prajapati', '@Gul']);
    assert.equal(withMentions('no tags', ['Gul']), 'no tags');
    assert.deepEqual(withMentions('see @a.b', ['a+b']), ['see @a.b']); // names are matched literally, not as patterns
});

test('web addresses become links that open in a new tab; nothing else does', async () => {
    const { withLinksAndMentions } = await load('views/chat/mentions.tsx');
    const links = (text) => [withLinksAndMentions(text, ['Gul'])].flat().filter(p => p?.type === 'a').map(p => p.props.href);
    assert.deepEqual(links('see https://ateliersupport.com/a?b=1, and www.vayuindia.com.'), ['https://ateliersupport.com/a?b=1', 'https://www.vayuindia.com']);
    assert.deepEqual(links('(http://x.com/y)'), ['http://x.com/y']);
    assert.deepEqual(links('javascript:alert(1) or ftp://x.com or a@b.com'), []);
    assert.equal(withLinksAndMentions('plain words', ['Gul']), 'plain words');
    const [, link] = withLinksAndMentions('go https://x.com now', []);
    assert.equal(link.props.target, '_blank');
    assert.equal(link.props.rel, 'noopener noreferrer');
    // A mention beside a link still highlights.
    const mixed = withLinksAndMentions('@Gul https://x.com', ['Gul']);
    assert.equal(mixed[0].props.children.find(p => typeof p !== 'string').props.children, '@Gul');
});
