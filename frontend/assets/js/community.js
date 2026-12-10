(() => {
  'use strict';

  const feed = document.getElementById('communityFeed');
  const postForm = document.getElementById('communityPostForm');
  const postInput = document.getElementById('communityPostText');
  const postButton = document.getElementById('communityPostButton');
  const loadMoreButton = document.getElementById('communityLoadMore');
  const notice = document.getElementById('communityNotice');

  const PAGE_SIZE = 20;
  let offset = 0;
  let loading = false;
  let hasMore = true;

  function element(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function showNotice(message, type = 'success') {
    notice.textContent = message;
    notice.className = `community-notice ${type}`;
  }

  function clearNotice() {
    notice.textContent = '';
    notice.className = 'community-notice';
  }

  function postId(post) {
    return post.id || post.post_id;
  }

  function authorName(post) {
    return post.author_name || post.display_name || 'Community member';
  }

  function createPostCard(post) {
    const id = postId(post);
    const card = element('article', 'community-card');
    card.dataset.postId = id;

    const heading = element('div', 'community-author', authorName(post));
    const meta = element(
      'div',
      'community-meta',
      post.created_at ? new Date(post.created_at).toLocaleString() : ''
    );
    const body = element('p', 'community-post-body', post.body || post.content || '');

    const actions = element('div', 'community-actions');
    const likeButton = element(
      'button',
      'community-button community-secondary',
      `Like (${Number(post.likes ?? post.like_count ?? 0)})`
    );
    likeButton.type = 'button';
    likeButton.addEventListener('click', () => toggleLike(id, likeButton));

    const commentCount = element(
      'span',
      'community-meta',
      `${Number(post.comments ?? post.comment_count ?? 0)} comments`
    );

    actions.append(likeButton, commentCount);

    const commentsSection = element('section', 'community-comments');
    const commentsHeading = element('strong', '', 'Comments');
    const commentsList = element('div', '');
    const commentForm = element('form', 'community-comment-form');
    const commentInput = element('input', '');

    commentInput.type = 'text';
    commentInput.maxLength = 2000;
    commentInput.placeholder = 'Write a comment...';
    commentInput.required = true;
    commentInput.setAttribute('aria-label', 'Write a comment');

    const commentButton = element('button', 'community-button', 'Comment');
    commentButton.type = 'submit';

    commentForm.append(commentInput, commentButton);
    commentForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const text = commentInput.value.trim();
      if (!text) return;

      commentButton.disabled = true;
      try {
        await window.NPW_API.post(
          `/api/community/posts/${encodeURIComponent(id)}/comments`,
          { content: text }
        );
        commentInput.value = '';
        await loadComments(id, commentsList);
        showNotice('Comment added.');
      } catch (error) {
        showNotice(error.message || 'Could not add your comment.', 'error');
      } finally {
        commentButton.disabled = false;
      }
    });

    commentsSection.append(commentsHeading, commentsList, commentForm);
    card.append(heading, meta, body, actions, commentsSection);

    loadComments(id, commentsList);
    return card;
  }

  async function loadComments(id, container) {
    try {
      const result = await window.NPW_API.get(
        `/api/community/posts/${encodeURIComponent(id)}/comments`
      );
      const comments = Array.isArray(result)
        ? result
        : result.comments || result.items || [];

      container.replaceChildren();

      if (!comments.length) {
        container.append(element('p', 'community-meta', 'No comments yet.'));
        return;
      }

      for (const comment of comments) {
        const item = element('div', 'community-comment');
        item.append(
          element('strong', '', comment.author_name || 'Community member'),
          element('p', 'community-post-body', comment.body || comment.content || ''),
          element(
            'span',
            'community-meta',
            comment.created_at ? new Date(comment.created_at).toLocaleString() : ''
          )
        );
        container.append(item);
      }
    } catch {
      container.replaceChildren(
        element('p', 'community-meta', 'Comments could not be loaded.')
      );
    }
  }

  async function toggleLike(id, button) {
    button.disabled = true;

    try {
      const result = await window.NPW_API.post(
        `/api/community/posts/${encodeURIComponent(id)}/like`,
        {}
      );

      const liked = Boolean(result.liked);
      const count = Number(result.likes ?? result.like_count ?? 0);
      button.textContent = `${liked ? 'Unlike' : 'Like'} (${count})`;
    } catch (error) {
      showNotice(error.message || 'Could not update your like.', 'error');
    } finally {
      button.disabled = false;
    }
  }

  async function loadFeed(reset = false) {
    if (loading || (!hasMore && !reset)) return;

    loading = true;
    loadMoreButton.disabled = true;

    if (reset) {
      offset = 0;
      hasMore = true;
      feed.replaceChildren(element('p', 'community-empty', 'Loading community posts...'));
    }

    try {
      const result = await window.NPW_API.get(
        `/api/community/posts?limit=${PAGE_SIZE}&offset=${offset}`
      );

      const posts = Array.isArray(result)
        ? result
        : result.posts || result.items || [];

      if (reset) feed.replaceChildren();

      for (const post of posts) {
        feed.append(createPostCard(post));
      }

      offset += posts.length;
      hasMore = posts.length === PAGE_SIZE;
      loadMoreButton.hidden = !hasMore;

      if (offset === 0) {
        feed.append(element('p', 'community-empty', 'No community posts yet. Be the first to share something.'));
      }
    } catch (error) {
      if (reset) feed.replaceChildren();
      feed.append(
        element('p', 'community-empty', error.message || 'Could not load the community feed.')
      );
    } finally {
      loading = false;
      loadMoreButton.disabled = false;
    }
  }

  postForm.addEventListener('submit', async (event) => {
    event.preventDefault();
    clearNotice();

    const body = postInput.value.trim();
    if (!body) {
      showNotice('Write something before publishing.', 'error');
      return;
    }

    postButton.disabled = true;
    postButton.textContent = 'Publishing...';

    try {
      await window.NPW_API.post('/api/community/posts', { content: body });
      postInput.value = '';
      showNotice('Your post has been published.');
      await loadFeed(true);
    } catch (error) {
      showNotice(error.message || 'Your post could not be published.', 'error');
    } finally {
      postButton.disabled = false;
      postButton.textContent = 'Publish post';
    }
  });

  loadMoreButton.addEventListener('click', () => loadFeed(false));

  if (!window.NPW_API) {
    feed.textContent = 'The application API client could not be loaded.';
    return;
  }

  loadFeed(true);
})();
