import type { CollectionConfig } from 'payload'

import { authenticated } from '../access'

export const LearnArticles: CollectionConfig = {
  slug: 'learn-articles',
  admin: {
    useAsTitle: 'title',
    defaultColumns: ['title', 'slug', 'locale', 'category', '_status', 'updatedAt'],
  },
  versions: {
    drafts: true,
  },
  access: {
    read: ({ req: { user } }) => {
      if (user) return true
      return {
        _status: {
          equals: 'published',
        },
      }
    },
    create: authenticated,
    update: authenticated,
    delete: authenticated,
  },
  fields: [
    {
      name: 'title',
      type: 'text',
      required: true,
    },
    {
      name: 'slug',
      type: 'text',
      required: true,
      unique: true,
      index: true,
      admin: {
        description: 'Public path on learn.gogocash.co/{slug}',
      },
    },
    {
      name: 'metaTitle',
      type: 'text',
      admin: {
        description: 'SEO title; defaults to title when empty on the public Learn site',
      },
    },
    {
      name: 'metaDescription',
      type: 'textarea',
    },
    {
      name: 'hubDesc',
      type: 'textarea',
      admin: {
        description: 'Short blurb for /learn hub cards',
      },
    },
    {
      name: 'content',
      type: 'textarea',
      required: true,
      admin: {
        description: 'Markdown body rendered by the public Learn site',
        rows: 24,
      },
    },
    {
      name: 'category',
      type: 'relationship',
      relationTo: 'learn-categories',
      required: true,
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'locale',
      type: 'select',
      required: true,
      defaultValue: 'en',
      options: [
        { label: 'English', value: 'en' },
        { label: 'Thai', value: 'th' },
      ],
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'order',
      type: 'number',
      required: true,
      defaultValue: 0,
      admin: {
        position: 'sidebar',
      },
    },
    {
      name: 'featured',
      type: 'checkbox',
      defaultValue: false,
      admin: {
        position: 'sidebar',
        description: 'Pin on the Learn hub featured strip',
      },
    },
    {
      name: 'gitbookPath',
      type: 'text',
      admin: {
        position: 'sidebar',
        description: 'Source path from gogocash.gitbook.io (import metadata)',
        readOnly: true,
      },
    },
    {
      name: 'gitbookPageId',
      type: 'text',
      index: true,
      admin: {
        position: 'sidebar',
        description: 'GitBook API page id (stable key for re-import)',
        readOnly: true,
      },
    },
  ],
}
