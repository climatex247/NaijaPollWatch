(() => {
  'use strict';

  const feed = document.getElementById('communityFeed');
  const postForm = document.getElementById('communityPostForm');
  const postInput = document.getElementById('communityPostText');
  const postButton = document.getElementById('communityPostButton');
  const loadMoreButton = document.getElementById('communityLoadMore');
  const notice = document.getElementById('communityNotice');

  const PAGE_SIZE = 20;
  let avatarUrls = {};
  async function loadAvatarUrls(ids) {
    const userIds = [...new Set((ids || []).filter(Boolean).map(String))];
    if (!userIds.length) return;
    try {
      const result = await window.NPW_API.post('/api/members/profile/photos', { userIds });
      avatarUrls = { ...avatarUrls, ...(result.photos || {}) };
    } catch (error) {
      console.warn('Community member photos unavailable:', error.message);
    }
  }
  function avatar(userId, name) {
    const img = document.createElement('img');
    img.alt = name ? name + ' profile photo' : 'Member profile photo';
    img.width = 40;
    img.height = 40;
    img.style.cssText = 'width:40px;height:40px;border-radius:50%;object-fit:cover;background:#e2e8f0;vertical-align:middle;margin-right:10px';
    img.src = avatarUrls[String(userId)] || 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="20" fill="#cbd5e1"/><circle cx="20" cy="15" r="7" fill="#64748b"/><path d="M5 39c1-9 6-13 15-13s14 4 15 13" fill="#64748b"/></svg>');
    return img;
  }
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

    const heading = element('div', 'community-author');
    heading.append(avatar(post.user_id, authorName(post)), document.createTextNode(authorName(post)));
    const meta = element(
      'div',
      'community-meta',
      post.created_at ? new Date(post.created_at).toLocaleString() : ''
    );
    const body = element('p', 'community-post-body', post.body || post.content || '');

    const actions = element('div', 'community-actions');
    const alreadyLiked = Boolean(post.liked_by_me ?? post.liked ?? false);
    const likeButton = element(
      'button',
      'community-button community-secondary',
      `${alreadyLiked ? 'Unlike' : 'Like'} (${Number(post.likes ?? post.like_count ?? 0)})`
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
      await loadAvatarUrls(comments.map(comment => comment.user_id));
      container.replaceChildren();

      if (!comments.length) {
        container.append(element('p', 'community-meta', 'No comments yet.'));
        return;
      }

      for (const comment of comments) {
        const item = element('div', 'community-comment');
        item.append(
          avatar(comment.user_id, comment.author_name || 'Community member'),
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
      await loadAvatarUrls(posts.map(post => post.user_id));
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
