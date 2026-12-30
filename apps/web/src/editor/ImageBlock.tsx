import { Node, mergeAttributes } from '@tiptap/core';
import { NodeViewWrapper, ReactNodeViewRenderer, type NodeViewProps } from '@tiptap/react';
import { Trash2 } from 'lucide-react';

function ImageBlockView({ node, updateAttributes, deleteNode, selected, editor }: NodeViewProps) {
  const assetId = String(node.attrs.assetId ?? '');
  const alt = String(node.attrs.alt ?? '');
  const caption = String(node.attrs.caption ?? '');
  const src = assetId ? `/api/assets/${assetId}` : '';

  return (
    <NodeViewWrapper
      as="figure"
      className={`image-block${selected ? ' is-selected' : ''}`}
      data-image-block="true"
      contentEditable={false}
    >
      <div className="image-frame">
        {src ? (
          <img src={src} alt={alt} draggable={false} />
        ) : (
          <div className="image-missing">Image file unavailable</div>
        )}
      </div>
      {editor.isEditable ? (
        <figcaption className="image-fields">
          <input
            className="image-caption-input"
            value={caption}
            placeholder="Write a caption…"
            aria-label="Image caption"
            onChange={(event) => updateAttributes({ caption: event.target.value.slice(0, 240) })}
            onKeyDown={(event) => event.stopPropagation()}
            onMouseDown={(event) => event.stopPropagation()}
          />
          <div className="image-alt-row">
            <input
              className="image-alt-input"
              value={alt}
              placeholder="Alt text: describe the image for screen readers"
              aria-label="Image alt text"
              onChange={(event) => updateAttributes({ alt: event.target.value.slice(0, 240) })}
              onKeyDown={(event) => event.stopPropagation()}
              onMouseDown={(event) => event.stopPropagation()}
            />
            <button
              type="button"
              className="image-remove"
              title="Remove image"
              aria-label="Remove image"
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => deleteNode()}
            >
              <Trash2 size={14} strokeWidth={1.8} />
            </button>
          </div>
        </figcaption>
      ) : (
        caption && <figcaption className="image-caption-readonly">{caption}</figcaption>
      )}
    </NodeViewWrapper>
  );
}

export const ImageBlock = Node.create({
  name: 'imageBlock',
  group: 'block',
  atom: true,
  selectable: true,
  draggable: false,

  addAttributes() {
    return {
      assetId: { default: '' },
      alt: { default: '' },
      caption: { default: '' },
    };
  },

  parseHTML() {
    return [{ tag: 'figure[data-image-block]' }];
  },

  renderHTML({ HTMLAttributes }) {
    return ['figure', mergeAttributes(HTMLAttributes, { 'data-image-block': 'true' })];
  },

  addNodeView() {
    return ReactNodeViewRenderer(ImageBlockView, { stopEvent: () => true });
  },
});
