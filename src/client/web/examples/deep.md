What if the worker dies after storing the thumbnail for the waterfall photo in my Iceland notebook but before marking the job complete?
The thumbnail exists, but the job still looks like it's running. We need a way for another worker to take over.

How can another worker tell that the first one has died?
It can't tell for sure. Instead, we can give the first worker a temporary claim on the job called a lease.

What happens when the lease expires?
Another worker can claim the job and start generating the waterfall thumbnail again.

What if the first worker was just slow and is still generating the thumbnail?
Both workers could finish, and the first worker could overwrite the second worker's result. We need a way to reject writes from a worker whose claim is stale.

How can we tell which worker has the stale claim?
Each time a worker claims the job, we give it a higher number called a fencing token. The worker with the lower number has the older claim.

Where do we check the fencing token?
The database can check it when a worker marks the job complete. That still leaves the thumbnail itself in a separate storage system.

How do we stop the stale worker from overwriting the thumbnail in storage?
We could give each attempt its own filename and let the database decide which file the Iceland notebook displays.

What happens to the first worker's file if it dies before the database records that filename?
The file sits unused until we clean it up. That raises a simpler question about whether we need separate files for identical thumbnails.

Would it matter if both workers wrote the same waterfall thumbnail to the same filename?
If both produce the same image and storage replaces the file atomically, repeating the write leaves us with the same result. That's what makes the write idempotent.

What could make the two waterfall thumbnails different?
You might crop the waterfall photo while the first worker is still running. A worker using the original photo could then overwrite the thumbnail of your new crop.

How can we keep the original photo and the new crop from sharing a thumbnail filename?
Include the photo's revision in the filename. The Iceland notebook can then request the thumbnail for the revision it currently shows.

Does each retry for the same revision still need its own fencing token?
We can skip fencing for thumbnail writes if every retry produces an equivalent image. We still need to decide whether a stale worker can safely mark the job complete.

When would it be safe for a stale worker to mark the job complete?
If the job belongs to one photo revision and completion only means its thumbnail is available, either worker can establish that fact. Marking an already completed job complete again changes nothing.

What would you keep in the first version of the Iceland notebook's thumbnail worker?
I'd use a lease for recovery, one thumbnail filename per photo revision, and an idempotent completion update that runs after storage confirms the write. I'd leave out fencing tokens and per-attempt files while those guarantees hold.