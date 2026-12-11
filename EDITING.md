# How to edit the church website

This guide is for whoever keeps the words and photos on auburnumcva.org up to
date. You do not need to install anything. Everything here can be done in a
web browser on github.com.

## How the site is put together

Each page of the site is one file:

| Page on the site | File to edit |
|------------------|--------------|
| Home | `index.html` |
| About | `about/index.html` |
| Ministries | `ministries/index.html` |
| Contact | `contact/index.html` |
| Facilities Use Form | `facilities-use/index.html` |
| Privacy Policy | `privacy-policy/index.html` |
| Terms of Use | `terms-of-use/index.html` |

Photos are in `assets/img/`. Documents people can download are in
`assets/docs/`. Colors and fonts are at the top of `assets/css/styles.css`.

Leave `src/` and `wrangler.jsonc` alone. They run the forms and the hosting,
and a mistake there can take the site down. Ask before changing them.

## The golden rule

**Change only the words between the tags.** A page file looks like this:

```html
<h2>Join Us This Sunday</h2>
<p>Worship begins at <strong>10:00 AM</strong> every Sunday.</p>
```

The parts in angle brackets (`<h2>`, `</h2>`, `<p>`, `<strong>`) are tags.
They tell the browser how to show the words. Edit the words, keep the tags.
Every opening tag like `<p>` needs its closing tag `</p>`.

A few characters are written as codes so they display correctly:

| To show | Type |
|---------|------|
| & | `&amp;` |
| ’ (apostrophe, as in you’re) | `&rsquo;` |
| — (long dash) | `&mdash;` |

Lines that look like `<!-- EDIT: ... -->` are notes for you. Visitors never
see them. They mark the spots that change most often.

## Making a change, step by step

1. Go to the repository on github.com and open the file you want to change.
2. Click the pencil icon (**Edit this file**).
3. Make your change.
4. Click **Commit changes...**
5. Write a short note saying what you changed, for example
   `Update Sunday School time`.
6. Choose **Create a new branch for this commit and start a pull request**,
   then click **Propose changes**, then **Create pull request**.
7. A reviewer looks it over. When they approve and merge it, the change goes
   live within a minute or two.

A pull request is a "please check my work" step. Nothing you do can break
the live site until someone approves it, so do not be afraid to try.

## Common jobs

### Change the service times

The times appear in three places. Search each file for `EDIT: service times`
or `EDIT: one "time-card"`:

- `index.html`, the "Join Us This Sunday" paragraph
- `index.html`, the "Every Week at Auburn" cards
- `contact/index.html`, the "Plan Your Visit" paragraph

### Change the phone number, email or address

These are in the footer of **every** page, plus the contact page cards. The
phone number is written two ways, and both must change:

```html
<a href="tel:+15403824478">(540) 382-4478</a>
```

The first is what a phone dials (`+1` then ten digits, no spaces). The second
is what people read. Use GitHub's search box to find every copy: search the
repository for `382-4478` and for `5403824478`.

On the contact and facilities pages the number also appears in the forms'
error messages near the bottom of the file. The search finds those too.

### Replace a photo

1. Give the new photo a short lowercase name with dashes and no spaces, such
   as `easter-2027.jpg`. Keep it under about 500 KB. A photo 1600 pixels wide
   is plenty.
2. In GitHub, open `assets/img/`, click **Add file > Upload files**, and
   upload it (as a pull request, like any other change).
3. In the page file, find the old photo's name and replace it:

```html
<img src="/assets/img/easter-2027.jpg" alt="The congregation on Easter morning" ...>
```

4. Rewrite the `alt` text to describe the new photo in a few words. People
   using screen readers hear it in place of the picture.
5. Change `width` and `height` to the new photo's size in pixels.

The big photos at the top of each page, and the four ministry photos, are set
differently. Look for `background-image:url('/assets/img/...')` and change
the file name there.

**Before posting photos of people,** and especially of children, make sure
the church has permission. Ask the pastor if you are not sure.

Only use photos the church took, or photos that are clearly free to use. Add
a line to `CREDITS.md` for any photo that did not come from the church.

### Add the facilities use guidelines

1. Upload the PDF to `assets/docs/` with exactly this name:
   `facilities-use-guidelines.pdf`
2. Open `facilities-use/index.html` and find the note that starts
   `<!-- GUIDELINES:`. It tells you which paragraph to replace and gives you
   the new one to paste in.

To update the guidelines later, upload a new PDF with the same name. Nothing
else needs to change.

### Turn on the calendar

Events are kept in a Google Calendar, not in this repository, so adding an
event never needs a website change.

To show the calendar on the home page the first time:

1. In Google Calendar, open the church calendar's **Settings and sharing**.
   Under **Access permissions**, make it available to the public.
2. Under **Integrate calendar**, copy the **Calendar ID**.
3. Open `index.html` and find the note that starts `<!-- CALENDAR:`.
4. Delete that note's first line (from `<!-- CALENDAR:` through `See
   EDITING.md.`) and its last line (`-->`), leaving the `<div
   class="calendar-wrap">` block.
5. Replace `CALENDAR_ID` with the ID you copied. If the ID contains `@`,
   type `%40` in its place.

### Add a ministry

Open `ministries/index.html`. Each ministry is one block:

```html
<div class="ministry" style="background-image:url('/assets/img/choir.jpg')">
  <h3>Music Ministry</h3>
  <p>Join the choir or praise team.</p>
</div>
```

Copy a whole block, from `<div class="ministry"` to its `</div>`, paste it
after the last one, and change the photo, the name and the description.

### Add a new page

Ask for help with this one the first time. A new page needs its own folder
and `index.html`, a link in the header and footer of every other page, and a
line in `sitemap.xml`.

## If something looks wrong

Every change is saved in GitHub's history, so anything can be undone. Open
the pull request that caused the problem and click **Revert**, or ask the
person who reviews your changes.
