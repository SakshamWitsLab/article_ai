import { forwardRef, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Extension, type Editor, type Range } from '@tiptap/core';
import { ReactRenderer } from '@tiptap/react';
import Suggestion from '@tiptap/suggestion';
import tippy, { type Instance } from 'tippy.js';
import { Code, Heading2, Heading3, Image as ImageIcon, List, ListOrdered, Minus, Quote, Sigma, Type, type LucideIcon } from 'lucide-react';

export interface SlashItem {
  title: string;
  hint: string;
  keywords: string;
  icon: LucideIcon;
  run: (context: { editor: Editor; range: Range }) => void;
}

export interface SlashMenuHandle {
  onKeyDown: (event: KeyboardEvent) => boolean;
}

interface SlashMenuProps {
  items: SlashItem[];
  command: (item: SlashItem) => void;
}

const SlashMenu = forwardRef<SlashMenuHandle, SlashMenuProps>(function SlashMenu({ items, command }, ref) {
  const [selected, setSelected] = useState(0);
  const listRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    setSelected(0);
  }, [items]);

  useEffect(() => {
    const node = listRef.current?.querySelector<HTMLElement>(`[data-index="${selected}"]`);
    node?.scrollIntoView({ block: 'nearest' });
  }, [selected]);

  const choose = (index: number) => {
    const item = items[index];
    if (item) command(item);
  };

  useImperativeHandle(
    ref,
    () => ({
      onKeyDown: (event: KeyboardEvent) => {
        if (event.key === 'ArrowDown') {
          setSelected((value) => (items.length ? (value + 1) % items.length : 0));
          return true;
        }
        if (event.key === 'ArrowUp') {
          setSelected((value) => (items.length ? (value - 1 + items.length) % items.length : 0));
          return true;
        }
        if (event.key === 'Enter') {
          if (items.length) choose(selected);
          return true;
        }
        return false;
      },
    }),
    [items, selected],
  );

  if (items.length === 0) {
    return (
      <div className="slash-menu" role="listbox" aria-label="Insert block">
        <div className="slash-empty">No block matches that.</div>
      </div>
    );
  }

  return (
    <div className="slash-menu" role="listbox" aria-label="Insert block" ref={listRef}>
      {items.map((item, index) => {
        const Icon = item.icon;
        return (
          <button
            key={item.title}
            type="button"
            role="option"
            aria-selected={index === selected}
            data-index={index}
            className={`slash-item${index === selected ? ' is-selected' : ''}`}
            onMouseEnter={() => setSelected(index)}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => choose(index)}
          >
            <span className="slash-icon">
              <Icon size={16} strokeWidth={1.8} />
            </span>
            <span className="slash-copy">
              <span className="slash-title">{item.title}</span>
              <span className="slash-hint">{item.hint}</span>
            </span>
          </button>
        );
      })}
    </div>
  );
});

export interface SlashActions {
  pickImage: () => void;
  openMath: (mode: 'inline' | 'block') => void;
}

function makeItems(actions: SlashActions): SlashItem[] {
  return [
    {
      title: 'Text',
      hint: 'Plain paragraph',
      keywords: 'text paragraph body p',
      icon: Type,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).setParagraph().run(),
    },
    {
      title: 'Heading',
      hint: 'Large section heading',
      keywords: 'heading h2 title section',
      icon: Heading2,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).setHeading({ level: 2 }).run(),
    },
    {
      title: 'Subheading',
      hint: 'Smaller subsection heading',
      keywords: 'heading h3 subheading subsection',
      icon: Heading3,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).setHeading({ level: 3 }).run(),
    },
    {
      title: 'Quote',
      hint: 'Set text apart as a quotation',
      keywords: 'quote blockquote citation',
      icon: Quote,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleBlockquote().run(),
    },
    {
      title: 'Bulleted list',
      hint: 'A simple list of points',
      keywords: 'bullet list unordered ul',
      icon: List,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleBulletList().run(),
    },
    {
      title: 'Numbered list',
      hint: 'A list in sequence',
      keywords: 'numbered ordered list ol',
      icon: ListOrdered,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleOrderedList().run(),
    },
    {
      title: 'Code block',
      hint: 'Monospaced block for source code',
      keywords: 'code block pre snippet',
      icon: Code,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).toggleCodeBlock().run(),
    },
    {
      title: 'Image',
      hint: 'Upload a picture from this computer',
      keywords: 'image picture photo upload figure',
      icon: ImageIcon,
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.pickImage();
      },
    },
    {
      title: 'Display formula',
      hint: 'Centered equation, sent to Medium as an image',
      keywords: 'math formula equation latex block display',
      icon: Sigma,
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.openMath('block');
      },
    },
    {
      title: 'Inline formula',
      hint: 'Small formula inside a sentence',
      keywords: 'math formula equation latex inline',
      icon: Sigma,
      run: ({ editor, range }) => {
        editor.chain().focus().deleteRange(range).run();
        actions.openMath('inline');
      },
    },
    {
      title: 'Divider',
      hint: 'A horizontal rule between sections',
      keywords: 'divider separator rule hr line',
      icon: Minus,
      run: ({ editor, range }) => editor.chain().focus().deleteRange(range).setHorizontalRule().run(),
    },
  ];
}

export function createSlashExtension(actions: SlashActions) {
  const items = makeItems(actions);

  return Extension.create({
    name: 'slashCommand',

    addOptions() {
      return {
        suggestion: {
          char: '/',
          startOfLine: false,
          allowSpaces: false,
          items: ({ query }: { query: string }) => {
            const needle = query.trim().toLowerCase();
            if (!needle) return items;
            return items.filter((item) => `${item.title} ${item.keywords}`.toLowerCase().includes(needle));
          },
          command: ({ editor, range, props }: { editor: Editor; range: Range; props: SlashItem }) => {
            props.run({ editor, range });
          },
          render: () => {
            let component: ReactRenderer<SlashMenuHandle, SlashMenuProps> | null = null;
            let popup: Instance[] | null = null;
            return {
              onStart: (props: any) => {
                component = new ReactRenderer(SlashMenu, { props, editor: props.editor });
                if (!props.clientRect) return;
                popup = tippy('body', {
                  getReferenceClientRect: props.clientRect,
                  appendTo: () => document.body,
                  content: component.element,
                  showOnCreate: true,
                  interactive: true,
                  trigger: 'manual',
                  placement: 'bottom-start',
                  offset: [0, 8],
                  maxWidth: 'none',
                  theme: 'stet-pop',
                  animation: false,
                });
              },
              onUpdate: (props: any) => {
                component?.updateProps(props);
                if (props.clientRect) popup?.[0]?.setProps({ getReferenceClientRect: props.clientRect });
              },
              onKeyDown: (props: any) => {
                if (props.event.key === 'Escape') {
                  popup?.[0]?.hide();
                  return true;
                }
                return component?.ref?.onKeyDown(props.event) ?? false;
              },
              onExit: () => {
                popup?.[0]?.destroy();
                component?.destroy();
                popup = null;
                component = null;
              },
            };
          },
        },
      };
    },

    addProseMirrorPlugins() {
      return [
        Suggestion({
          editor: this.editor,
          ...this.options.suggestion,
        }),
      ];
    },
  });
}
