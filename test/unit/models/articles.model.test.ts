import assert from 'assert'
import { Article, BaseArticle } from '@/models/articles.model.js'

const snippet = "Janvier 1998 Le magazine de l'Université de Lausanne"
const doc = { id: 'AS-1998-01-01-a-i0001', lg_s: 'fr', item_type_s: 'ar', snippet_plain: snippet } as any

describe('titles in the articles model', () => {
  it('leaves a missing title empty and keeps the whole excerpt', () => {
    const item = BaseArticle.solrFactory({} as any)(doc)
    assert.strictEqual(item.title, '')
    assert.strictEqual(item.excerpt, snippet)
  })

  it('does not make up a title in the full model either', () => {
    const item = new Article({ id: doc.id, excerpt: snippet })
    assert.strictEqual(item.title, '')
    assert.strictEqual(item.excerpt, snippet)
  })

  it('keeps an original title and removes it from the start of the excerpt', () => {
    const item = BaseArticle.solrFactory({} as any)({ ...doc, title_txt_fr: 'Janvier 1998' })
    assert.strictEqual(item.title, 'Janvier 1998')
    assert.strictEqual(item.excerpt.trim(), "Le magazine de l'Université de Lausanne")
  })
})
